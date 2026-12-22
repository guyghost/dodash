import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { createDayJournal } from "./paper-stop-day-storage.mjs";
import { replayStopHandoff } from "./paper-stop-handoff.mjs";

it("V3: only an existing complete synthetic journal is eligible, without writes", async () => {
	const dir = mkdtempSync(join(tmpdir(), "handoff-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "day.sqlite");
	for (const args of [[], ["--public"], ["simulate", file]])
		await expect(replayStopHandoff(args)).rejects.toThrow("INVALID_COMMAND");
	await expect(replayStopHandoff([file])).rejects.toThrow();
	expect(existsSync(file)).toBe(false);
	createDayJournal(file).close();
	const bytes = readFileSync(file);
	await expect(replayStopHandoff([file])).rejects.toThrow("INCOMPLETE_DAY");
	expect(readFileSync(file).equals(bytes)).toBe(true);
});
