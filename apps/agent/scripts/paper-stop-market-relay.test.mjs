import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, it } from "vitest";
import { T } from "./paper-stop-market-relay-fixture.mjs";
import { openMarketRelay } from "./paper-stop-market-relay-store.mjs";

const parent = mkdtempSync(join(tmpdir(), "relay-"));
afterAll(() => rmSync(parent, { recursive: true, force: true }));
function bench(dir, ...names) {
	return promisify(execFile)(
		process.execPath,
		[
			"--no-experimental-fetch",
			join(import.meta.dirname, "paper-stop-market-relay.mjs"),
			dir,
			...names,
		],
		{ env: {}, timeout: 290000 },
	);
}
it("rejects unknown / repeated sources and directory reuse before bootstrap", async () => {
	const dir = join(parent, "unused");
	for (const args of [
		[dir, "--public-once"],
		[dir, "control", "control"],
		[parent, "gap"],
	]) {
		await expect(bench(...args)).rejects.toMatchObject({
			code: 1,
			stdout: "",
			stderr: expect.stringContaining("RELAY_CHECK_FAILED"),
		});
	}
	expect(existsSync(dir)).toBe(false);
}, 15000);
it("V3: two processes serve 119 slots across a restart, without replacing missed or shallow observations", async () => {
	const dir = join(parent, "private");
	const { stdout } = await bench(dir, "control", "gap", "thin");
	expect(statSync(dir).mode & 0o777).toBe(0o700);
	expect(stdout).not.toContain(dir);
	expect(stdout).not.toMatch(
		/SOL|portfolio|cash|levels|price|enteredAt|previousIndicators/,
	);
	const { control, gap, thin } = JSON.parse(stdout).scenarios;
	expect(gap).toMatchObject({
		code: "INCOMPLETE",
		books: 46,
		reservations: 47,
		steps: [],
		sales: [],
		begins: 0,
		verified: null,
	});
	expect(thin).toMatchObject({
		code: "INSUFFICIENT_DEPTH",
		books: 59,
		reservations: 59,
		steps: [],
		sales: [],
		begins: 1,
		verified: null,
	});
	expect(control).toMatchObject({
		restartAfter: "PUBLISHED",
		code: "MATCH",
		revision: 14,
		books: 119,
		reservations: 119,
		relayBooks: [14, 14],
		begins: 2,
		sales: [],
	});
	for (const run of ["direct", "restart"]) {
		const store = openMarketRelay(join(dir, `control-${run}.sqlite`), {
			readOnly: true,
		});
		try {
			const events = store.events();
			expect(
				events
					.filter((e) => e.type === "BOOK")
					.map((e) => [e.slotAt, e.revision, e.generation]),
			).toEqual(
				Array.from({ length: 119 }, (_, i) => [
					T + 75000 + i * 5000,
					i < 59 ? 12 : 13,
					i < 59 ? 1 : 2,
				]),
			);
			expect(
				events
					.filter((e) => !["RESERVE", "BOOK"].includes(e.type))
					.map((e) => e.type),
			).toEqual([
				"START",
				"BEGIN",
				"RESULT",
				"PUBLISH",
				"BEGIN",
				"RESULT",
				"PUBLISH",
				"VERIFIED",
			]);
			expect(store.read()).toMatchObject({
				code: "MATCH",
				hash: control.verified,
				inFlight: null,
				nextAt: null,
			});
		} finally {
			store.close();
		}
		expect(control.wall[run]).toHaveLength(2);
		for (const [i, t] of control.wall[run].entries()) {
			expect(t.startUs).toBeLessThanOrEqual(t.finishUs);
			expect(t.finishUs).toBeLessThanOrEqual(t.deliveryUs);
			expect(t.observations.map((o) => o.slotMs)).toEqual([
				360000 + i * 300000,
				365000 + i * 300000,
			]);
			for (const r of t.observations)
				expect(r.reserveUs).toBeLessThanOrEqual(r.receiptUs);
			const overlaps = t.observations.some(
				(r) => t.startUs <= r.reserveUs && r.receiptUs <= t.finishUs,
			);
			expect(t.verdict).toBe(overlaps ? "OVERLAP" : "NO_OVERLAP");
		}
	}
}, 300000);
