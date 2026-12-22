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
import { STOP_DAY as grid } from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import { runDay } from "./paper-stop-day.mjs";
import { dayBatches, daySteps } from "./paper-stop-day-engine.mjs";
import { createDayJournal, openDayJournal } from "./paper-stop-day-storage.mjs";

function target() {
	const dir = mkdtempSync(join(tmpdir(), "day-cli-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	return join(dir, "day.sqlite");
}
it("prepares only the blocked synthetic manifest and rejects public or ambiguous arguments", async () => {
	const plan = await runDay(["prepare"]);
	expect(plan.arm).toBe("NOT_AUTHORIZED");
	expect(plan.manifestSha256).toBe(
		createHash("sha256").update(JSON.stringify(grid)).digest("hex"),
	);
	const file = target();
	for (const args of [
		[],
		["arm", file],
		["public", file],
		["simulate"],
		["prepare", file],
		["report", file, "--public"],
	])
		await expect(runDay(args)).rejects.toThrow("INVALID_COMMAND");
	expect(existsSync(file)).toBe(false);
});
it("does not create missing reports or replace foreign files", async () => {
	const file = target();
	for (const command of ["report", "resume"])
		await expect(runDay([command, file])).rejects.toThrow();
	expect(existsSync(file)).toBe(false);
	writeFileSync(file, "foreign");
	for (const command of ["simulate", "resume", "report"])
		await expect(runDay([command, file])).rejects.toThrow();
	expect(readFileSync(file, "utf8")).toBe("foreign");
});
it("refuses incomplete reports and halts an uncertain batch without replaying it", async () => {
	const file = target(),
		journal = createDayJournal(file),
		runId = grid.localId;
	journal.append({
		type: "SIMULATE",
		runId,
		now: grid.startAt - 1,
		revision: 0,
	});
	journal.append({ type: "TICK", runId, now: grid.firstDueAt, revision: 1 });
	journal.close();
	const bytes = readFileSync(file);
	await expect(runDay(["report", file])).rejects.toThrow("INCOMPLETE_DAY");
	expect(readFileSync(file).equals(bytes)).toBe(true);
	await expect(runDay(["resume", file])).rejects.toThrow("NOT_RESUMABLE");
	const reader = openDayJournal(file, true);
	try {
		expect(reader.snapshot().state).toMatchObject({
			status: "halted",
			code: "LOST",
			cursor: 0,
			totals: { candlePosts: 4 },
		});
	} finally {
		reader.close();
	}
});
it("validates every synthetic connector, including both repeated pattern boundaries", async () => {
	const batches = dayBatches();
	expect(batches).toHaveLength(288);
	expect(batches[0].series[0].candles[0].start).toBe(grid.archiveStart);
	expect(batches.at(-1).close).toBe(grid.endAt);
	let rows = 0;
	for (const [i, b] of batches.entries())
		for (const [j, { candles }] of b.series.entries()) {
			rows += candles.length;
			if (i)
				expect(candles[0]).toEqual(batches[i - 1].series[j].candles.at(-1));
		}
	expect(rows).toBe(3100);
	await expect(daySteps(null, 289).next()).rejects.toThrow("INVALID_CURSOR");
	await expect(
		daySteps(
			{ arm: "C", revision: 1, closeAt: grid.firstClose, candles: {} },
			2,
		).next(),
	).rejects.toThrow("INVALID_CONNECTOR");
});
