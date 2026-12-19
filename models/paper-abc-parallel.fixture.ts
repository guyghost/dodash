import { ABC_PROTOCOL as protocol } from "./paper-abc-holdout.js";
import { paperAbcFingerprint, paperAbcOpen } from "./paper-abc-parallel.js";
import type {
	PaperAbcBatch,
	PaperAbcCursor,
	PaperAbcPreflight,
	PaperAbcReceipt,
	PaperAbcState,
} from "./paper-abc-parallel.types.js";

const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"] as const;
function flatBook(): PaperAbcState {
	return {
		balances: {
			"BTC-USD": 10000,
			"ETH-USD": 10000,
			"SOL-USD": 10000,
			"XRP-USD": 10000,
		},
		limit: 20000,
	};
}

/** Journal probes only. No historical prices, fills or economic results. */
export function paperAbcFixture(runId = "synthetic-abc") {
	const firstClose = 201 * protocol.intervalMs;
	const preflight: PaperAbcPreflight = {
		runId,
		mode: "SYNTHETIC_LOCAL",
		transport: "SIMULATED",
		broker: "SIMULATED",
		version: "P1.7a-v1",
		firstClose,
		warmup: { "BTC-USD": 200, "ETH-USD": 200, "SOL-USD": 200, "XRP-USD": 200 },
		arms: (["A", "B", "C"] as const).map((arm) => ({
			arm,
			identity: `${runId}:${arm}`,
			config: protocol.arms[arm].configHash,
			flat: true,
			state: flatBook(),
		})),
	};
	function probe(previous: PaperAbcCursor): PaperAbcBatch {
		const close = previous.close + protocol.intervalMs;
		const candles = products.map((productId, i) => ({
			productId,
			close,
			price: 100 + i,
		}));
		const fingerprint = paperAbcFingerprint(candles);
		const receipts = preflight.arms.map(
			({ arm, identity, config }): PaperAbcReceipt => ({
				runId,
				arm,
				identity,
				config,
				close,
				fingerprint,
				previousRevision: previous.revisions[arm],
				revision: previous.revisions[arm] + 1,
				decisions: products.map((productId) => ({
					productId,
					decision:
						arm === "B" && productId === "ETH-USD" ? "RISK_REFUSED" : "HOLD",
				})),
				operations: products.map((productId) => ({
					productId,
					operationId: `probe-${close}`,
				})),
				state: flatBook(),
			}),
		);
		return {
			...paperAbcOpen(previous, { close, asOf: close, fingerprint, candles }),
			receipts,
		};
	}
	const batch = probe({
		runId,
		close: firstClose - protocol.intervalMs,
		fingerprint: "GENESIS",
		revisions: { A: 0, B: 0, C: 0 },
	});
	const next = probe({
		runId,
		close: firstClose,
		fingerprint: batch.snapshot.fingerprint,
		revisions: { A: 1, B: 1, C: 1 },
	});
	const duplicate: PaperAbcBatch = {
		...structuredClone(batch),
		previous: structuredClone(next.previous),
		expectedClose: next.expectedClose,
	};
	return { preflight, batch, duplicate, next };
}
