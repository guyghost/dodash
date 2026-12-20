import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ABC_CONTINUOUS as pilot } from "@dodash/models";
import { afterEach, expect, it, vi } from "vitest";
import { startPaperAbcWatch } from "./abc-watch-runtime.mjs";

const { runId, version, mode, firstClose } = pilot;
const expectedRun = { runId, version, mode, private: true, approved: true };
afterEach(() => vi.useRealTimers());
it("V1: no configured run means no SQLite handles or timers", async () => {
	vi.useFakeTimers();
	const observer = await startPaperAbcWatch({});
	expect(observer.snapshot().code).toBe("DISABLED");
	expect(vi.getTimerCount()).toBe(0);
});
it("V2/V3: independent minute clock warns, escalates and restores across restarts without changing the economic file", async () => {
	vi.useFakeTimers();
	vi.setSystemTime(firstClose);
	const dir = mkdtempSync(join(tmpdir(), "abc-watch-"));
	const paperPath = join(dir, "paper.db");
	const alerts = new DatabaseSync(":memory:");
	let observer;
	try {
		const paper = new DatabaseSync(paperPath);
		try {
			paper.exec(
				`CREATE TABLE abc_control(id,manifest,cursor,state,stopped);CREATE TABLE abc_books(arm,revision); CREATE TABLE abc_batches(revision,close_ms);INSERT INTO abc_books VALUES ('A',0),('B',0),('C',0)`,
			);
			paper
				.prepare(`INSERT INTO abc_control VALUES (1,?,0,'waiting',0)`)
				.run(JSON.stringify(pilot));
		} finally {
			paper.close();
		}
		const before = readFileSync(paperPath);
		const options = { paperPath, alerts, expectedRun };
		observer = await startPaperAbcWatch(options);
		expect(observer.snapshot().code).toBe("WAITING");
		await vi.advanceTimersByTimeAsync(4 * 60000);
		expect(observer.events()).toEqual([]);
		await vi.advanceTimersByTimeAsync(60000);
		expect(observer.snapshot().code).toBe("LATE");
		observer.stop();
		observer = await startPaperAbcWatch(options);
		await vi.advanceTimersByTimeAsync(10 * 60000);
		expect(observer.events().map((s) => s.effect)).toEqual([
			"INCIDENT_OPENED",
			"ESCALATED",
		]);
		expect(observer.snapshot().code).toBe("LAG_LIMIT");
		expect(readFileSync(paperPath)).toEqual(before);
		observer.stop();
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		observer?.stop();
		alerts.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
it("V3: write failure stops scheduling and never claims delivery", async () => {
	vi.useFakeTimers();
	const alerts = new DatabaseSync(":memory:");
	const observer = await startPaperAbcWatch({
		expectedRun,
		alerts,
		paperPath: "/nonexistent/abc-watch-missing.db",
	});
	expect(observer.snapshot().code).toBe("UNAVAILABLE");
	alerts.close();
	await vi.advanceTimersByTimeAsync(60000);
	expect(observer.snapshot().code).toBe("WRITE_FAILED");
	expect(vi.getTimerCount()).toBe(0);
});
