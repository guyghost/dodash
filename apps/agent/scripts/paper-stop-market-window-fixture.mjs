import { ABC_PROTOCOL } from "@dodash/models";
import { syntheticCollectorResponses } from "./paper-stop-collector-fixture.mjs";

// Shift only the clock of the offline OHLCV fixture, never a book or a fill.
export function windowCandles(start, revision) {
	const base = Date.UTC(2026, 11, 23, 12, 1);
	const delta =
		Math.floor(start / ABC_PROTOCOL.intervalMs) * ABC_PROTOCOL.intervalMs -
		(base - 60_000);
	return syntheticCollectorResponses(revision, base).map((rows) =>
		rows.map((row) => ({ ...row, t: row.t + delta, T: row.T + delta })),
	);
}
