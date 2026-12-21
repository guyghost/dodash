import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPaperStopHistory } from "./paper-stop-bridge.mjs";
import {
	simulateStopComparison,
	syntheticStopFrame,
} from "./paper-stop-comparison.mjs";

function frame(scenario, slotAt, side = "LONG", stop = 100) {
	return syntheticStopFrame({
		scenario,
		slotAt,
		side,
		stop,
		productId: "ETH-USD",
		quantity: 2,
		openedAt: 0,
	});
}
it("V2: causal trigger, rebound and common slot use only the published stop", () => {
	for (const side of ["LONG", "SHORT"]) {
		const sign = side === "LONG" ? -1 : 1;
		const offset = (s, t, stop = 100) =>
			sign *
			(Number(
				frame(s, t, side, stop).raw.levels[side === "LONG" ? 0 : 1][0].px,
			) -
				stop);
		expect(offset("SUSTAINED", 75000)).toBeGreaterThan(
			offset("SUSTAINED", 65000),
		);
		expect(offset("REBOUND", 65000)).toBeGreaterThan(0);
		expect(offset("REBOUND", 70000)).toBeLessThan(0);
		expect(offset("SHARED", 70000)).toBeLessThan(0);
		expect(offset("SHARED", 75000)).toBeGreaterThan(0);
		expect(offset("CLEAR", 365000)).toBeLessThan(0);
		expect(offset("DELAYED", 295000)).toBeLessThan(0);
		expect(offset("DELAYED", 365000, 103)).toBeCloseTo(0.0206);
	}
});
it("V2: gaps and insufficient depth are not full fills", () => {
	expect(frame("GAP", 65000)).toBeNull();
	expect(frame("GAP", 70000).raw.time).toBe(70010);
	expect(frame("THIN", 65000).raw.levels[0][0].sz).toBe("1.0000000000");
});
it("V2: refuse absent or invalid journal without creating it", async () => {
	const dir = mkdtempSync(join(tmpdir(), "paired-"));
	const file = join(dir, "bad.sqlite");
	try {
		await expect(simulateStopComparison(file)).rejects.toThrow(
			"INVALID_HISTORY",
		);
		expect(existsSync(file)).toBe(false);
		writeFileSync(file, "bad");
		await expect(simulateStopComparison(file)).rejects.toThrow(
			"INVALID_HISTORY",
		);
	} finally {
		rmSync(dir, { recursive: true });
	}
});
const week = process.env.STOP_COMPARISON_FIXTURE;
it.runIf(week)(
	"V3: identical weekly ledger and replay, shared reads, termination and intact archive",
	async () => {
		const digest = () =>
			createHash("sha256").update(readFileSync(week)).digest("hex");
		const before = digest();
		const control = readPaperStopHistory(week);
		expect(control).toEqual(
			JSON.parse(
				readFileSync(
					new URL(
						"../../../docs/analysis/evidence-paper-stop-bridge-2026-12-21.json",
						import.meta.url,
					),
					"utf8",
				),
			),
		);
		const a = await simulateStopComparison(week);
		expect(await simulateStopComparison(week)).toEqual(a);
		expect(digest()).toBe(before);
		expect(a.open).toEqual([]);
		expect(a.control.paired.count).toBe(0);
		expect(a.control.paired.fastDelta).toBeNull();
		expect(a.injected.paired.count).toBe(8);
		expect(a.injected.closed).toBe(21);
		expect(a.injected.paperNet).toBe(control.paperNet);
		expect(a.missing).toBe(3);
		expect(
			a.scenarios.filter((x) => x.scenario === "SHARED").map((x) => x.reads),
		).toEqual([3, 3, 3]);
		expect(
			a.scenarios.filter((x) => x.scenario === "SUSTAINED").map((x) => x.reads),
		).toEqual([2, 2, 2]);
		expect(
			a.scenarios.find(
				(x) => x.scenario === "DELAYED" && x.productId === "SOL-USD",
			).reads,
		).toBe(47);
	},
	60000,
);
