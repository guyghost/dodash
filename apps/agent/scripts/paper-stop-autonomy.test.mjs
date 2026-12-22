import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildAutonomyPlan, STOP_DAY } from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import { runAutonomy } from "./paper-stop-autonomy.mjs";
import {
	createAutonomyJournal,
	openAutonomyJournal,
} from "./paper-stop-autonomy-storage.mjs";
import {
	autonomyTransport,
	simulateAutonomy,
} from "./paper-stop-autonomy-transport.mjs";

function target() {
	const dir = mkdtempSync(join(tmpdir(), "autonomy-cli-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	return join(dir, "transport.sqlite");
}
it("V2: no public command, no implicit journal creation, unreadable inspection unavailable", async () => {
	const file = target(),
		day = `${file}.missing`;
	for (const args of [
		[],
		["arm", day, file],
		["public", day, file],
		["simulate", day],
		["inspect", day, file, "-1"],
		["resume", day, file, "--force"],
	])
		await expect(runAutonomy(args)).rejects.toThrow("INVALID_COMMAND");
	expect(await runAutonomy(["inspect", day, file, "100"])).toEqual({
		watch: "UNAVAILABLE",
	});
	for (const action of ["simulate", "resume", "report", "stop"])
		await expect(runAutonomy([action, day, file])).rejects.toThrow();
	expect(existsSync(day) || existsSync(file)).toBe(false);
});
it("V2: restart after the last result emits FINISH only", () => {
	const plan = buildAutonomyPlan([]).slice(0, 1),
		file = target(),
		head = "a".repeat(64);
	const first = createAutonomyJournal(file, plan, head);
	try {
		first.append({ type: "SIMULATE", now: STOP_DAY.firstDueAt - 1 });
		first.append({ type: "RESERVE", index: 0, now: plan[0].sendAt });
		first.append(autonomyTransport(plan[0], 0, -1));
	} finally {
		first.close();
	}
	const next = openAutonomyJournal(file, plan, head);
	try {
		expect(
			simulateAutonomy(next, { plan }, 1, () => {
				throw Error("DUPLICATE");
			}),
		).toMatchObject({ status: "ended", cursor: 1 });
		expect(next.snapshot().seq).toBe(4);
	} finally {
		next.close();
	}
});
it("V3: distinct delays and the unavailable L2 use the slot deadline, not another request", () => {
	const a = { kind: "L2", slotAt: 5000, sendAt: 5450 };
	expect(autonomyTransport(a, 2, 2)).toEqual({
		type: "RESULT",
		outcome: "UNAVAILABLE",
		now: 7000,
		index: 2,
	});
	expect(autonomyTransport(a, 1, 2).now).not.toBe(
		autonomyTransport(a, 0, 2).now,
	);
});
