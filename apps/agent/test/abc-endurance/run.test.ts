import {
	ABC_CONTINUOUS,
	ABC_ENDURANCE,
	createPaperAbcWatch,
} from "@dodash/models";
import { expect, it } from "vitest";
import { abcConfig } from "../../../../packages/backtest/scripts/parity-config.js";
import { rollingIndicators } from "../../../../packages/backtest/scripts/parity-indicators.js";
import {
	createWatchJournal,
	readWatchEvidence,
} from "../../scripts/abc-watch-storage.mjs";
import { createSqliteStorage } from "../sqlite-storage.js";
import { enduranceCandles } from "./fixture.js";
import { createEnduranceStorage } from "./guard-fixture.js";
import { manifestFor, runEndurance } from "./run.js";
import type { WakeOptions } from "./wake.js";

it("V2/V4 refuses invalid preflight without creating economic tables", async () => {
	const { storage, db } = createEnduranceStorage();
	await expect(
		runEndurance(
			storage,
			manifestFor("version", ABC_ENDURANCE.maxDurationMs, false),
			() => 1,
		),
	).rejects.toThrow("INVALID_CONFIG");
	expect(db.prepare("SELECT name FROM sqlite_master").all()).toHaveLength(0);
});
// Separate fast integration path for the driver, guard, machine and SQLite. The
// opt-in Tau proof is independent of this SWI-only integration test.
it.skipIf(process.env.ABC_ENDURANCE_SWI !== "1")(
	"V1/V2: 147 guarded cold invocations, pause and both recovery boundaries",
	async () => {
		const { storage, db } = createEnduranceStorage();
		let now = 100000;
		const manifest = manifestFor(
			"test-v1",
			now + ABC_ENDURANCE.maxDurationMs,
			true,
		);
		const inputs = Array.from({ length: 144 }, (_, i) => enduranceCandles(i));
		const grid = Object.fromEntries(
			abcConfig.products.map((id) => [
				id,
				rollingIndicators(
					inputs.flatMap((v) => v[id]!),
					abcConfig.indicators,
				),
			]),
		);
		const compute: NonNullable<WakeOptions["compute"]> = (_, previous) => {
			const i = previous.control.cursor;
			return {
				closedBatch: inputs[i]!,
				indicators: Object.fromEntries(
					abcConfig.products.map((id) => [
						id,
						grid[id]!.slice(i ? 200 + i : 0, 201 + i).map((v, n) =>
							!i && n < 199 ? null : v,
						),
					]),
				),
			};
		};
		const run = () => runEndurance(storage, manifest, () => now, compute);
		// The watch follows simulated close times, not the accelerated guard clock.
		const { runId, version, mode, startAt, intervalMs } = ABC_CONTINUOUS;
		let observedAt = startAt;
		const journal = createWatchJournal(createSqliteStorage().db, runId);
		const watch = createPaperAbcWatch({
			expectedRun: { runId, version, mode, private: true, approved: true },
			now: () => observedAt,
			read: () => readWatchEvidence(db),
			journal,
		});
		await watch.send("ENABLE");
		for (let i = 1; i <= 144; i++) {
			if (i === 48)
				expect(await run()).toMatchObject({ code: "INTERRUPTED", cursor: 47 });
			const r = await run();
			expect(r).toMatchObject({
				code: i === 96 ? "RECONCILED" : "COMMITTED",
				cursor: i,
				proofHash: manifest.hashes[i - 1],
				state: i === 144 ? "draining" : "waiting",
			});
			observedAt = startAt + i * intervalMs + 60000;
			expect(await watch.send("TICK")).toMatchObject({
				state: "healthy",
				cursor: i,
				effect: "NONE",
			});
			if (i === 72) {
				await expect(run()).rejects.toThrow("PAUSE");
				now += 90000;
			}
		}
		expect(await run()).toMatchObject({ code: "STOPPED", state: "stopped" });
		expect(await run()).toMatchObject({
			code: "VERIFIED_STOP",
			state: "completed",
			attempt: 147,
		});
		await expect(run()).rejects.toThrow("COMPLETED");
		expect(await watch.send("TICK")).toMatchObject({
			state: "halted",
			code: "STOPPED",
			cursor: 144,
		});
		expect(journal.events().map((e) => e.code)).toEqual(["STOPPED"]);
		expect(db.prepare("SELECT COUNT(*) AS n FROM abc_batches").get()?.n).toBe(
			144,
		);
	},
	90000,
);
