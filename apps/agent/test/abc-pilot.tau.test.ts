import {
	ABC_PILOT,
	type ContinuousStages,
	paperAbcPilotRequests,
} from "@dodash/models";
import { expect, it } from "vitest";
import { enduranceCandles } from "./abc-endurance/fixture.js";
import oracle from "./abc-endurance/oracle.json" with { type: "json" };
import { hashCanonical } from "./abc-endurance/proof.js";
import { AbcJournal } from "./abc-lab/journal.js";
import { runLocalPilotWake } from "./abc-pilot.js";
import { createSqliteStorage } from "./sqlite-storage.js";

// Includes the first cross-runtime discrepancy. Freeze expected outputs only;
// the path under test computes Tau over the decoded OHLCV, never the oracle.
it.skipIf(process.env.ABC_PILOT_TAU !== "1")(
	"P1.9 V2/V3: four Hyperliquid-format ticks via Tau match exact V1 decision and book proofs",
	async () => {
		const { storage, db } = createSqliteStorage();
		const cold = () => new AbcJournal(storage);
		cold().initialize({
			A: { arm: "A", revision: 0 },
			B: { arm: "B", revision: 0 },
			C: { arm: "C", revision: 0 },
		});
		for (let cursor = 0; cursor < 4; cursor++) {
			const closed = enduranceCandles(cursor);
			const prior = cursor ? enduranceCandles(cursor - 1) : null;
			const raw = paperAbcPilotRequests(cursor)!.map(({ req }, i) => {
				const id = ABC_PILOT.products[i]!;
				const bars = prior ? [prior[id]!.at(-1)!, ...closed[id]!] : closed[id]!;
				return bars.map(({ start, open, high, low, close, volume }) => ({
					t: start,
					T: start + 299999,
					s: req.coin,
					i: req.interval,
					o: String(open),
					h: String(high),
					l: String(low),
					c: String(close),
					v: String(volume),
					n: 1,
				}));
			});
			const now = ABC_PILOT.firstClose + cursor * ABC_PILOT.intervalMs + 60000;
			expect(await runLocalPilotWake(cold(), now, raw)).toBe("COMMIT_OK");
			const snap = cold().read();
			if (snap === "CONFLICT") throw Error("CONFLICT");
			const expected = oracle.proofs[cursor]!;
			expect(hashCanonical(snap.books)).toBe(expected.books);
			const saved = db
				.prepare("SELECT evidence FROM abc_batches WHERE revision=?")
				.get(cursor + 1);
			const stages = JSON.parse(String(saved?.evidence)) as Omit<
				ContinuousStages["A"],
				"next"
			>[];
			const decisions = Object.fromEntries(
				stages.map((s) => [s.arm, s.decisions.map((d) => d.decision)]),
			);
			expect(hashCanonical(decisions)).toBe(expected.decisions);
			expect(cold().counts().decisions).toBe(12 * (cursor + 1));
		}
	},
	90000,
);
