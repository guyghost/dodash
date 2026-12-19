import protocol from "./paper-abc-holdout.json" with { type: "json" };
import type { BreakoutHoldoutArm } from "./paper-breakout-holdout.js";

for (const arm of Object.values(protocol.arms)) Object.freeze(arm);
for (const value of Object.values(protocol))
	if (typeof value === "object") Object.freeze(value);
export const ABC_PROTOCOL = Object.freeze(protocol);
export const ABC_HOLDOUT = Object.freeze({
	startAt: Date.parse(protocol.startInclusive),
	endAt: Date.parse(protocol.endExclusive),
	archiveStart: Date.parse(protocol.archiveStart),
	intervalMs: protocol.intervalMs,
	warmup: protocol.warmup,
	count: protocol.countPerProduct,
	products: Object.freeze(protocol.products),
});
const grid = ABC_HOLDOUT;
const ids = ["A", "B", "C"] as const;
type Id = (typeof ids)[number];
type Versions = Record<"agent" | "replay" | "analysis", string>;
export type AbcHoldoutArm = BreakoutHoldoutArm & {
	shortEntry: string;
	atrAdaptiveTrailing: boolean;
	portfolio: BreakoutHoldoutArm["portfolio"] & {
		capital: number;
		realized: number;
		unrealized: number;
		fees: number;
		reservation: number;
		open: number;
		meanGrossExposure: number;
		limits: { pending: number };
	};
};
type Input = {
	asOf: number;
	manifest?: { protocol: string; versions: Versions; after: Versions };
	grid?: {
		firstClose: number;
		count: number;
		intervalMs: number;
		products: readonly string[];
		datasetHash: string;
	};
	arms?: Record<Id, AbcHoldoutArm>;
};
const digest = (s: string) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const nonnegative = (n: number) => Number.isFinite(n) && n >= 0;
function valid(id: Id, arm: AbcHoldoutArm, dataset: string) {
	const expected = protocol.arms[id],
		p = arm?.portfolio;
	return (
		!!p &&
		arm.configHash === expected.configHash &&
		arm.shortEntry === expected.shortEntry &&
		arm.atrAdaptiveTrailing === expected.atrAdaptiveTrailing &&
		arm.datasetHash === dataset &&
		arm.parity === "MATCH" &&
		arm.compared === grid.count * grid.products.length &&
		(["agent", "replay"] as const).every(
			(k) =>
				digest(arm.traceHashes?.[k]) &&
				arm.traceHashes[k] === arm.repeated?.[k],
		) &&
		p.capital === protocol.initialUsdPerProduct * grid.products.length &&
		count(p.closed) &&
		count(p.open) &&
		p.open <= grid.products.length &&
		count(p.limits?.pending) &&
		p.limits.pending <= grid.products.length &&
		nonnegative(p.fees) &&
		nonnegative(p.reservation) &&
		nonnegative(p.meanGrossExposure) &&
		nonnegative(p.maxDrawdown) &&
		Number.isFinite(p.pnl) &&
		Number.isFinite(p.realized) &&
		Number.isFinite(p.unrealized) &&
		Math.abs(p.pnl - p.realized - p.unrealized) < 5e-8 &&
		(p.open !== 0 || p.unrealized === 0) &&
		(p.limits.pending !== 0 || p.reservation === 0) &&
		(p.profitFactor === null || nonnegative(p.profitFactor)) &&
		(p.sharpe?.ok === false ||
			(p.sharpe?.ok === true &&
				Number.isFinite(p.sharpe.sharpe) &&
				p.sharpe.observations === grid.count &&
				p.sharpe.convention?.kind === "CALENDAR_365" &&
				p.sharpe.convention.intervalMs === grid.intervalMs))
	);
}
const idle = (status: "INVALID" | "WAITING" | "INCONCLUSIVE") =>
	({ status, filter: "NOT_TESTED", trailing: "NOT_TESTED" }) as const;
/** A research verdict only. No campaign commands or clock access. */
export function resolvePaperAbcHoldout({
	asOf,
	manifest,
	grid: g,
	arms,
}: Input) {
	if (!count(asOf)) return idle("INVALID");
	if (asOf < grid.endAt) return idle("WAITING");
	if (
		manifest?.protocol !== protocol.protocol ||
		!(["agent", "replay", "analysis"] as const).every(
			(k) =>
				digest(manifest.versions?.[k]) &&
				manifest.versions[k] === manifest.after?.[k],
		) ||
		!g ||
		g.firstClose !== grid.startAt + grid.intervalMs ||
		g.intervalMs !== grid.intervalMs ||
		g.count !== grid.count ||
		!Array.isArray(g.products) ||
		g.products.length !== grid.products.length ||
		!grid.products.every((p, i) => g.products[i] === p) ||
		!digest(g.datasetHash) ||
		!arms ||
		Object.keys(arms).length !== ids.length ||
		!ids.every(
			(id) => Object.hasOwn(arms, id) && valid(id, arms[id], g.datasetHash),
		)
	)
		return idle("INVALID");
	const a = arms.A.portfolio,
		b = arms.B.portfolio,
		c = arms.C.portfolio,
		r = protocol.criteria;
	if (
		[a, b, c].some((p) => p.closed < r.minClosedPerArm) ||
		[b, c].some((p) => p.profitFactor === null || !p.sharpe.ok)
	)
		return idle("INCONCLUSIVE");
	const passes = (p: typeof b, other: typeof a) =>
		p.pnl > other.pnl &&
		p.pnl > r.minPnlExclusive &&
		p.maxDrawdown <= a.maxDrawdown &&
		p.maxDrawdown <= r.maxDrawdownFraction &&
		p.profitFactor !== null &&
		p.profitFactor > r.minProfitFactorExclusive &&
		p.sharpe.ok &&
		p.sharpe.sharpe > r.minCalendarSharpeExclusive;
	if (!passes(b, a))
		return {
			status: "NOT_CONFIRMED",
			filter: "NOT_CONFIRMED",
			trailing: "NOT_TESTED",
		} as const;
	return passes(c, b)
		? ({
				status: "FILTER_AND_ATR",
				filter: "CONFIRMED",
				trailing: "CONFIRMED",
			} as const)
		: ({
				status: "FILTER_ONLY",
				filter: "CONFIRMED",
				trailing: "NOT_CONFIRMED",
			} as const);
}
