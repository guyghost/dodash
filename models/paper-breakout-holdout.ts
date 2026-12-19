const startAt = Date.UTC(2026, 11, 20);
const endAt = Date.UTC(2027, 0, 5);
const intervalMs = 300_000;
const warmup = 200;
export const BREAKOUT_HOLDOUT = Object.freeze({
	startAt,
	endAt,
	intervalMs,
	warmup,
	archiveStart: startAt - warmup * intervalMs,
	count: (endAt - startAt) / intervalMs,
	products: Object.freeze(["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"]),
});

// Empreintes des deux bras approuvés, indépendantes des bougies.
export const BREAKOUT_CONFIGS = Object.freeze({
	A0_5M_LIVE:
		"ec81c280e8ad4c7844cb7387c76299a5159043bb41475227e95114f561193d04",
	A0_5M_NO_BRK:
		"7d87d4e8ab36b0672c465e898d3c7df123cf384c151fb3a2a0b2a6fd5c702136",
});
type Hashes = { agent: string; replay: string };
export interface BreakoutHoldoutArm {
	configHash: string;
	datasetHash: string;
	parity: string;
	compared: number;
	traceHashes: Hashes;
	repeated: Hashes;
	portfolio: {
		closed: number;
		pnl: number;
		maxDrawdown: number;
		profitFactor: number | null;
		sharpe:
			| { ok: false }
			| {
					ok: true;
					sharpe: number;
					observations: number;
					convention: { kind: string; intervalMs: number };
			  };
	};
}
interface HoldoutInput {
	asOf: number;
	grid?: {
		firstClose: number;
		count: number;
		intervalMs: number;
		products: readonly string[];
		datasetHash: string;
	};
	reference?: BreakoutHoldoutArm;
	candidate?: BreakoutHoldoutArm;
}
const digest = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
function verified(arm: BreakoutHoldoutArm, config: string, dataset: string) {
	const m = arm.portfolio;
	return (
		arm.configHash === config &&
		arm.datasetHash === dataset &&
		arm.parity === "MATCH" &&
		arm.compared ===
			BREAKOUT_HOLDOUT.count * BREAKOUT_HOLDOUT.products.length &&
		(["agent", "replay"] as const).every(
			(k) =>
				digest(arm.traceHashes?.[k]) &&
				arm.traceHashes[k] === arm.repeated?.[k],
		) &&
		!!m &&
		Number.isSafeInteger(m.closed) &&
		m.closed >= 0 &&
		Number.isFinite(m.pnl) &&
		Number.isFinite(m.maxDrawdown) &&
		m.maxDrawdown >= 0 &&
		(m.profitFactor === null ||
			(Number.isFinite(m.profitFactor) && m.profitFactor >= 0)) &&
		(m.sharpe?.ok === false ||
			(m.sharpe?.ok === true &&
				Number.isFinite(m.sharpe.sharpe) &&
				m.sharpe.observations === BREAKOUT_HOLDOUT.count &&
				m.sharpe.convention?.kind === "CALENDAR_365" &&
				m.sharpe.convention.intervalMs === intervalMs))
	);
}
/** Verdict de recherche uniquement : aucune commande de campagne. */
export function resolvePaperBreakoutHoldout({
	asOf,
	grid,
	reference,
	candidate,
}: HoldoutInput) {
	if (!Number.isSafeInteger(asOf) || asOf < 0) return "INVALID";
	if (asOf < endAt) return "WAITING";
	if (
		!grid ||
		grid.firstClose !== startAt + intervalMs ||
		grid.count !== BREAKOUT_HOLDOUT.count ||
		grid.intervalMs !== intervalMs ||
		!Array.isArray(grid.products) ||
		grid.products.length !== BREAKOUT_HOLDOUT.products.length ||
		!BREAKOUT_HOLDOUT.products.every((id, i) => grid.products[i] === id) ||
		!digest(grid.datasetHash) ||
		!reference ||
		!candidate ||
		!verified(reference, BREAKOUT_CONFIGS.A0_5M_LIVE, grid.datasetHash) ||
		!verified(candidate, BREAKOUT_CONFIGS.A0_5M_NO_BRK, grid.datasetHash) ||
		reference.traceHashes.agent === candidate.traceHashes.agent ||
		reference.traceHashes.replay === candidate.traceHashes.replay
	)
		return "INVALID";
	const a = reference.portfolio,
		b = candidate.portfolio;
	if (a.closed < 30 || b.closed < 30 || b.profitFactor === null || !b.sharpe.ok)
		return "INCONCLUSIVE";
	return b.pnl > a.pnl &&
		b.pnl > 0 &&
		b.maxDrawdown <= a.maxDrawdown &&
		b.maxDrawdown <= 0.25 &&
		b.profitFactor > 1.15 &&
		b.sharpe.sharpe > 0
		? "CONFIRMED"
		: "NOT_CONFIRMED";
}
