import { ABC_EXPERIMENT } from "./paper-abc-experiment.calendar.js";
import type { PaperAbcArm } from "./paper-abc-parallel.types.js";

/** All counters and PnL are cumulative at the end of a reconciled prefix.
 * Open positions and pending orders are simultaneous gauges, not flow counts. */
export type ExperimentArmStats = {
	arm: PaperAbcArm;
	revision: number;
	closeAt: number;
	capital: number;
	realized: number;
	unrealized: number;
	fees: number;
	maxDrawdown: number;
	closed: number;
	wins: number;
	open: number;
	pending: number;
};
export type ExperimentReportStats = Record<PaperAbcArm, ExperimentArmStats>;
export type ExperimentReportInput = {
	day: number;
	cursor: number;
	current?: ExperimentReportStats | null;
	previous?: ExperimentReportStats | null;
};

type Net = { dailyNet: number; cumulativeNet: number };
type ArmReport = Omit<ExperimentArmStats, "arm" | "revision" | "closeAt"> &
	Net & { winRate: number | null };
export type ExperimentReport =
	| { status: "INVALID" | "INCOMPLETE" }
	| {
			status: "REPORT_READY";
			day: number;
			cursor: number;
			closeAt: number;
			arms: Record<PaperAbcArm, ArmReport>;
			deltas: Record<"B-A" | "C-B" | "C-A", Net>;
	  };

const { startAt, intervalMs, count, products, initialUsdPerProduct } =
	ABC_EXPERIMENT;
const perDay = 86_400_000 / intervalMs;
const initial = products.length * initialUsdPerProduct;
const arms = ["A", "B", "C"] as const;
const counter = (n: number, max: number) =>
	Number.isSafeInteger(n) && n >= 0 && n <= max;
// Same tolerance as the dashboard reconciliation, never applied to reported values.
const matches = (a: number, b: number) => Math.abs(a - b) < 5e-8;
function validResult(closed: number, wins: number, realized: number) {
	if (!counter(wins, closed)) return false;
	if (!closed) return matches(realized, 0);
	if (!wins) return realized <= 0;
	return wins < closed || realized > 0;
}
function validPrefix(
	stats: ExperimentReportStats | null | undefined,
	revision: number,
): stats is ExperimentReportStats {
	return (
		!!stats &&
		Object.keys(stats).length === arms.length &&
		arms.every((arm) => {
			const s = stats[arm];
			return (
				Object.hasOwn(stats, arm) &&
				s?.arm === arm &&
				s.revision === revision &&
				s.closeAt === startAt + revision * intervalMs &&
				[s.capital, s.realized, s.unrealized, s.fees, s.maxDrawdown].every(
					Number.isFinite,
				) &&
				s.capital >= 0 &&
				s.fees >= 0 &&
				s.maxDrawdown >= 0 &&
				s.maxDrawdown <= 1 &&
				s.maxDrawdown >= 1 - s.capital / initial &&
				counter(s.closed, revision * products.length) &&
				validResult(s.closed, s.wins, s.realized) &&
				counter(s.open, products.length) &&
				counter(s.pending, products.length) &&
				(s.open > 0 || matches(s.unrealized, 0)) &&
				(s.open + s.closed > 0 || s.fees === 0) &&
				matches(s.capital - initial, s.realized + s.unrealized)
			);
		})
	);
}

function consistent(current: ExperimentArmStats, previous: ExperimentArmStats) {
	const closed = current.closed - previous.closed;
	return (
		counter(closed, perDay * products.length) &&
		validResult(
			closed,
			current.wins - previous.wins,
			current.realized - previous.realized,
		) &&
		current.fees >= previous.fees &&
		current.maxDrawdown >= previous.maxDrawdown &&
		current.maxDrawdown >=
			1 - current.capital / Math.max(initial, previous.capital) &&
		current.open + closed >= previous.open
	);
}

function project(
	s: ExperimentArmStats,
	previous?: ExperimentArmStats,
): ArmReport {
	const {
		capital,
		realized,
		unrealized,
		fees,
		maxDrawdown,
		closed,
		wins,
		open,
		pending,
	} = s;
	return {
		capital,
		dailyNet: capital - (previous?.capital ?? initial),
		cumulativeNet: capital - initial,
		realized,
		unrealized,
		fees,
		maxDrawdown,
		closed,
		wins,
		winRate: closed ? wins / closed : null,
		open,
		pending,
	};
}
const difference = (a: Net, b: Net): Net => ({
	dailyNet: a.dailyNet - b.dailyNet,
	cumulativeNet: a.cumulativeNet - b.cumulativeNet,
});

/** The latest common cursor gates availability only. The report is pinned to
 * midnight at the requested boundary, even after subsequent commits. */
export function experimentDailyReport({
	day,
	cursor,
	current,
	previous,
}: ExperimentReportInput): ExperimentReport {
	if (!counter(day, count / perDay) || day === 0 || !counter(cursor, count))
		return { status: "INVALID" };
	const revision = day * perDay;
	if (cursor < revision) return { status: "INCOMPLETE" };
	if (!validPrefix(current, revision)) return { status: "INVALID" };
	if (
		day === 1
			? previous != null
			: !validPrefix(previous, revision - perDay) ||
				!arms.every((arm) => consistent(current[arm], previous[arm]))
	)
		return { status: "INVALID" };
	const A = project(current.A, previous?.A),
		B = project(current.B, previous?.B),
		C = project(current.C, previous?.C);
	const deltas = {
		"B-A": difference(B, A),
		"C-B": difference(C, B),
		"C-A": difference(C, A),
	};
	if (
		!Object.values(deltas).every(
			(d) => Number.isFinite(d.cumulativeNet) && Number.isFinite(d.dailyNet),
		)
	)
		return { status: "INVALID" };
	return {
		status: "REPORT_READY",
		day,
		cursor: revision,
		closeAt: startAt + revision * intervalMs,
		arms: { A, B, C },
		deltas,
	};
}
