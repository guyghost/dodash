import type {
	AutonomyAttempt,
	PaperStopAutonomyEvent as Event,
	PaperStopAutonomyState as State,
} from "./paper-stop-autonomy.types.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

export type * from "./paper-stop-autonomy.types.js";

const time = (x: number) =>
	Number.isSafeInteger(x) && x >= 0 && x <= 8_640_000_000_000_000;
const publication = (revision: number) =>
	grid.startAt + revision * grid.intervalMs + grid.publicationDelayMs;
const minute = 60_000;
const empty: readonly number[] = Object.freeze([]);

export function isAutonomyAttempt(value: unknown): value is AutonomyAttempt {
	if (
		!value ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		Object.keys(value).length !== 6
	)
		return false;
	const { kind, productId, slotAt, sendAt, shared, revision } =
		value as AutonomyAttempt;
	if (
		!grid.products.some((id) => id === productId) ||
		!Number.isSafeInteger(revision) ||
		revision < 1 ||
		revision > grid.count ||
		!time(slotAt) ||
		!time(sendAt) ||
		sendAt < slotAt ||
		sendAt - slotAt > 500
	)
		return false;
	if (kind === "CANDLE")
		return (
			shared === false &&
			slotAt === grid.firstDueAt + (revision - 1) * grid.intervalMs
		);
	return (
		kind === "L2" &&
		slotAt % grid.observers.FAST_5 === 0 &&
		shared === (slotAt % grid.observers.FAST_15 === 0) &&
		sendAt >= publication(revision) &&
		sendAt < Math.min(publication(revision + 1), grid.endAt)
	);
}
/** Dernière milliseconde admissible, commune à la veille et au contrôle. */
export function autonomyDeadline(a: AutonomyAttempt) {
	return a.kind === "CANDLE"
		? a.sendAt + 30_000
		: Math.min(
				a.slotAt + 2000,
				publication(a.revision + 1) - 1,
				grid.endAt - 1,
			);
}
export function initialPaperStopAutonomy(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		cursor: 0,
		lastAt: null,
		inFlight: empty,
		totals: Object.freeze({
			candles: 0,
			reads: 0,
			shared: 0,
			skipped: 0,
			ok: 0,
			missing: 0,
		}),
		recent: Object.freeze({ candles: empty, reads: empty }),
	});
}
function stop(
	state: State,
	code: State["code"],
	status: "failed" | "halted" = "failed",
): State {
	return Object.freeze({ ...state, status, code });
}
export function isAutonomyControlConsistent(
	s: State,
	plan: readonly AutonomyAttempt[],
): boolean {
	if (
		!s ||
		!Array.isArray(plan) ||
		!s.totals ||
		!Array.isArray(s.inFlight) ||
		!Array.isArray(s.recent?.candles) ||
		!Array.isArray(s.recent?.reads)
	)
		return false;
	const { cursor, totals: t, inFlight, recent, lastAt } = s;
	const ordered = (times: readonly number[]) =>
		times.every(
			(n, i) =>
				time(n) && lastAt !== null && n <= lastAt && (!i || n >= times[i - 1]!),
		);
	return (
		Number.isSafeInteger(cursor) &&
		cursor >= 0 &&
		cursor <= plan.length &&
		(lastAt === null ? s.status === "idle" && cursor === 0 : time(lastAt)) &&
		(s.status !== "ended" ||
			(cursor === plan.length && inFlight.length === 0)) &&
		[t.candles, t.reads, t.shared, t.skipped, t.ok, t.missing].every(
			(n) => Number.isSafeInteger(n) && n >= 0,
		) &&
		t.candles <= grid.maxCandlePosts &&
		t.reads + t.skipped <= grid.maxL2Reads &&
		t.shared <= t.reads &&
		t.candles + t.reads + t.skipped === cursor &&
		t.ok + t.missing + inFlight.length === t.candles + t.reads &&
		inFlight.length <= grid.products.length * 2 &&
		inFlight.every(
			(index, i) =>
				Number.isSafeInteger(index) &&
				index >= 0 &&
				index < cursor &&
				isAutonomyAttempt(plan[index]) &&
				lastAt !== null &&
				plan[index]!.sendAt <= lastAt &&
				(i === 0 || index > inFlight[i - 1]!),
		) &&
		recent.candles.length <= Math.min(t.candles, grid.products.length) &&
		recent.reads.length <= Math.min(t.reads, grid.maxL2PerMinute) &&
		ordered(recent.candles) &&
		ordered(recent.reads)
	);
}
function reserve(
	s: State,
	a: AutonomyAttempt,
	plan: readonly AutonomyAttempt[],
): State {
	const { cursor, inFlight, totals } = s;
	if (s.lastAt !== a.sendAt) return stop(s, "INVALID_TIME");
	if (
		inFlight.some(
			(index) =>
				plan[index]!.kind === a.kind && plan[index]!.productId === a.productId,
		)
	)
		return stop(s, "COLLISION");
	const cutoff = a.sendAt - minute;
	const candles = s.recent.candles.filter((t) => t > cutoff),
		reads = s.recent.reads.filter((t) => t > cutoff);
	const key = a.kind === "CANDLE" ? "candles" : "reads";
	if (
		key === "candles"
			? candles.length >= grid.products.length ||
				totals.candles >= grid.maxCandlePosts
			: reads.length >= grid.maxL2PerMinute || totals.reads >= grid.maxL2Reads
	)
		return stop(s, "BUDGET", "halted");
	const queues = { candles, reads };
	queues[key].push(a.sendAt);
	return Object.freeze({
		...s,
		code: "RESERVED",
		cursor: cursor + 1,
		inFlight: Object.freeze([...inFlight, cursor]),
		recent: Object.freeze({
			candles: Object.freeze(candles),
			reads: Object.freeze(reads),
		}),
		totals: Object.freeze({
			...totals,
			[key]: totals[key] + 1,
			shared: totals.shared + Number(a.shared),
		}),
	});
}
function settle(
	s: State,
	event: Extract<Event, { type: "RESULT" | "RATE_LIMIT" }>,
	plan: readonly AutonomyAttempt[],
): State {
	const { index, now } = event;
	if (!s.inFlight.includes(index)) return stop(s, "INVALID_SEQUENCE");
	const attempt = plan[index];
	if (!isAutonomyAttempt(attempt)) return stop(s, "INVALID_PLAN");
	if (
		event.type === "RESULT" &&
		event.outcome !== "OK" &&
		event.outcome !== "UNAVAILABLE"
	)
		return stop(s, "INVALID_RESULT");
	const ok =
		event.type === "RESULT" &&
		event.outcome === "OK" &&
		now <= autonomyDeadline(attempt);
	const result: State = Object.freeze({
		...s,
		code: ok ? "OK" : "MISSING",
		inFlight: Object.freeze(s.inFlight.filter((i) => i !== index)),
		totals: Object.freeze({
			...s.totals,
			ok: s.totals.ok + Number(ok),
			missing: s.totals.missing + Number(!ok),
		}),
	});
	if (event.type === "RATE_LIMIT") return stop(result, "RATE_LIMIT", "halted");
	return !ok && attempt.kind === "CANDLE"
		? stop(result, "CANDLE_UNAVAILABLE", "halted")
		: result;
}
/** Le plan complet est validé et lié au journal en amont. Aucun balayage du plan par événement. */
export function resolvePaperStopAutonomy(
	state: State,
	event: Event,
	plan: readonly AutonomyAttempt[],
): State {
	if (state.status === "ended") return state;
	if (state.status === "failed" || state.status === "halted")
		return event.type === "RESET"
			? Object.freeze({ ...state, status: "idle", code: "RESET" })
			: state;
	if (event.type === "ARM")
		return state.code === "RESET"
			? state
			: Object.freeze({ ...state, code: "NOT_AUTHORIZED" });
	const { now } = event;
	if (!time(now) || (state.lastAt !== null && now < state.lastAt))
		return stop(state, "INVALID_TIME");
	const s = { ...state, lastAt: now };
	if (event.type === "STOP") return stop(s, "STOPPED", "halted");
	if (
		!Array.isArray(plan) ||
		!plan.length ||
		plan.length > grid.maxCandlePosts + grid.maxL2Reads
	)
		return stop(s, "INVALID_PLAN");
	if (!isAutonomyControlConsistent(state, plan))
		return stop(s, "INVALID_COUNTERS");
	if (event.type === "SIMULATE") {
		if (s.status !== "idle") return stop(s, "INVALID_SEQUENCE");
		if (state.lastAt !== null || state.code === "RESET")
			return stop(s, "JOURNAL_USED");
		if (now >= grid.firstDueAt) return stop(s, "INVALID_TIME");
		return Object.freeze({ ...s, status: "running", code: "RUNNING" });
	}
	if (s.status !== "running") return stop(s, "INVALID_SEQUENCE");
	if (event.type === "RECOVER")
		return s.inFlight.length
			? stop(s, "LOST", "halted")
			: Object.freeze({ ...s, code: "RECOVERED" });
	if (event.type === "FINISH")
		return s.cursor === plan.length && !s.inFlight.length
			? Object.freeze({ ...s, status: "ended", code: "ENDED" })
			: stop(s, "INVALID_SEQUENCE");
	if (event.type === "RESULT" || event.type === "RATE_LIMIT")
		return settle(s, event, plan);
	if (
		(event.type !== "RESERVE" && event.type !== "SKIP") ||
		event.index !== s.cursor ||
		s.cursor >= plan.length
	)
		return stop(s, "INVALID_SEQUENCE");
	const a = plan[s.cursor];
	if (!isAutonomyAttempt(a)) return stop(s, "INVALID_PLAN");
	if (event.type === "SKIP") {
		if (a.kind !== "L2" || now <= a.slotAt + 500)
			return stop(s, "INVALID_TIME");
		return Object.freeze({
			...s,
			cursor: s.cursor + 1,
			code: "SKIPPED",
			totals: Object.freeze({ ...s.totals, skipped: s.totals.skipped + 1 }),
		});
	}
	return reserve(s, a, plan);
}
