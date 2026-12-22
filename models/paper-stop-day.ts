import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import { ABC_EXPERIMENT } from "./paper-abc-experiment.calendar.js";
import { ABC_HOLDOUT } from "./paper-abc-holdout.js";
import { initialPaperAbcPilot } from "./paper-abc-pilot.js";
import { BREAKOUT_HOLDOUT } from "./paper-breakout-holdout.js";
import { STOP_CAMPAIGN } from "./paper-stop-campaign.js";
import type {
	PaperStopDayEvent as Event,
	PaperStopDayState as State,
} from "./paper-stop-day.types.js";

export type * from "./paper-stop-day.types.js";

// Même économie et cadences que P2.0z, sans reprendre son calendrier ni ses preuves.
const {
	products,
	intervalMs,
	warmup,
	observers,
	wakeDelayMs,
	maxFastPerBatch,
	maxSlowPerBatch,
} = STOP_CAMPAIGN;
const runId = "STOP-C-20270131-v1";
const startAt = Date.UTC(2027, 0, 31),
	endAt = Date.UTC(2027, 1, 1);
const archiveStart = startAt - warmup * intervalMs;
const firstClose = startAt + intervalMs,
	count = (endAt - startAt) / intervalMs;
const firstDueAt = firstClose + wakeDelayMs,
	lastDueAt = endAt + wakeDelayMs;
const maxCandlePosts = count * products.length,
	maxL2Reads = count * maxFastPerBatch;
const candleRows = (cursor: number) =>
	cursor === 0 ? 0 : products.length * (warmup + 1 + 2 * (cursor - 1));
export const STOP_DAY = Object.freeze({
	runId,
	localId: `LOCAL-${runId}`,
	version: "P2.1e-v1",
	mode: "PAPER_ONLY",
	transport: "SYNTHETIC_ONLY",
	arm: "C",
	strategy: ABC_CONTINUOUS.arms.C,
	products,
	initialUsdPerProduct: ABC_CONTINUOUS.initialUsdPerProduct,
	broker: ABC_CONTINUOUS.broker,
	portfolioRisk: ABC_CONTINUOUS.portfolioRisk,
	indicators: STOP_CAMPAIGN.indicators,
	numericProfile: STOP_CAMPAIGN.numericProfile,
	oracleSha256: STOP_CAMPAIGN.oracleSha256,
	observers,
	archiveStart,
	startAt,
	endAt,
	firstClose,
	intervalMs,
	warmup,
	count,
	wakeDelayMs,
	publicationDelayMs: wakeDelayMs + 1,
	lagLimitMs: intervalMs,
	firstDueAt,
	lastDueAt,
	maxFastPerBatch,
	maxSlowPerBatch,
	maxL2PerMinute: STOP_CAMPAIGN.maxL2PerMinute,
	maxCandlePosts,
	maxCandleRows: candleRows(count),
	maxL2Reads,
} as const);
const disjoint = [
	BREAKOUT_HOLDOUT,
	ABC_HOLDOUT,
	ABC_EXPERIMENT,
	ABC_CONTINUOUS,
	STOP_CAMPAIGN,
].every(
	(other) => archiveStart >= other.endAt || lastDueAt < other.archiveStart,
);
const time = (n: number) =>
	Number.isSafeInteger(n) && n >= 0 && n <= 8_640_000_000_000_000;

/** La coquille calcule l’empreinte sur les octets de candidate. */
export function preparePaperStopDay(now: number) {
	const code =
		!disjoint || !time(now)
			? "INVALID_CONFIG"
			: now >= startAt
				? "EXPIRED"
				: "MISSING_EVIDENCE";
	return {
		state: code === "MISSING_EVIDENCE" ? "blocked" : "failed",
		code,
		runId,
		arm: "NOT_AUTHORIZED",
		candidate: JSON.stringify(STOP_DAY),
		missing: initialPaperAbcPilot().missing,
		archiveStart,
		startAt,
		endAt,
		firstDueAt,
		lastDueAt,
		intervalMs,
		volumes: {
			batches: count,
			candlePosts: maxCandlePosts,
			candleRows: candleRows(count),
			decisions: count * products.length,
			l2Reads: maxL2Reads,
			slowSlots: count * maxSlowPerBatch,
			totalPosts: maxCandlePosts + maxL2Reads,
		},
	} as const;
}
export function initialPaperStopDay(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		cursor: 0,
		dueAt: null,
		lastAt: null,
		publishedAt: null,
		totals: Object.freeze({
			candlePosts: 0,
			candleRows: 0,
			decisions: 0,
			reads: 0,
			shared: 0,
		}),
	});
}
const due = (cursor: number) => firstDueAt + cursor * intervalMs;
function counters(reads: number, shared: number, batches: number) {
	return (
		Number.isSafeInteger(reads) &&
		Number.isSafeInteger(shared) &&
		shared >= 0 &&
		shared <= reads &&
		shared <= batches * maxSlowPerBatch &&
		reads <= batches * maxFastPerBatch
	);
}
// Créneaux UTC dans [publication précédente, publication courante[, bornés à minuit.
function validReads(state: State, event: Extract<Event, { type: "COMMIT" }>) {
	const { reads, shared } = event;
	if (!counters(reads, shared, 1)) return false;
	const from = state.publishedAt;
	if (from === null) return reads === 0;
	const until = Math.min(event.publishedAt, endAt);
	const slots = (cadence: number) =>
		products.length *
		Math.max(0, Math.ceil(until / cadence) - Math.ceil(from / cadence));
	const fast = slots(observers.FAST_5),
		slow = slots(observers.FAST_15);
	return reads <= fast && shared <= slow && reads - shared <= fast - slow;
}
function validBudget({
	cursor,
	dueAt,
	status,
	lastAt,
	publishedAt,
	totals,
}: State) {
	const reserved = status === "pending";
	return (
		Number.isSafeInteger(cursor) &&
		cursor >= 0 &&
		cursor < count &&
		dueAt === due(cursor) &&
		lastAt !== null &&
		time(lastAt) &&
		(!reserved || lastAt >= dueAt) &&
		lastAt < dueAt + intervalMs &&
		totals.candlePosts === (cursor + Number(reserved)) * products.length &&
		totals.decisions === cursor * products.length &&
		totals.candleRows === candleRows(cursor) &&
		(cursor === 0
			? publishedAt === null
			: publishedAt !== null &&
				time(publishedAt) &&
				publishedAt ===
					startAt + cursor * intervalMs + STOP_DAY.publicationDelayMs &&
				publishedAt <= lastAt) &&
		counters(totals.reads, totals.shared, Math.max(0, cursor - 1))
	);
}
function stop(
	state: State,
	code: State["code"],
	status: "failed" | "halted" = "failed",
): State {
	return Object.freeze({ ...state, status, code, dueAt: null });
}
export function resolvePaperStopDay(state: State, event: Event): State {
	const { status, cursor, totals } = state;
	if (status === "ended") return state;
	if (status === "failed" || status === "halted")
		return event.type === "RESET"
			? Object.freeze({ ...state, status: "idle", code: "RESET" })
			: state;
	if (event.type === "ARM")
		return state.code === "RESET"
			? state
			: Object.freeze({ ...state, code: "NOT_AUTHORIZED" });
	if (event.type === "RESET") return stop(state, "INVALID_SEQUENCE");
	if (event.type !== "COMMIT" && event.runId !== STOP_DAY.localId)
		return stop(state, "INVALID_IDENTITY");
	const now = event.type === "COMMIT" ? event.publishedAt : event.now;
	if (!time(now) || (state.lastAt !== null && now < state.lastAt))
		return stop(state, "INVALID_TIME");
	const { revision } = event;
	if (event.type === "SIMULATE") {
		if (status !== "idle") return stop(state, "INVALID_SEQUENCE");
		if (state.lastAt !== null || state.code === "RESET")
			return stop(state, "JOURNAL_USED");
		if (revision !== 0) return stop(state, "INVALID_REVISION");
		if (!disjoint) return stop(state, "INVALID_CONFIG");
		if (now >= startAt) return stop(state, "EXPIRED");
		return Object.freeze({
			...state,
			status: "waiting",
			code: "WAIT",
			dueAt: firstDueAt,
			lastAt: now,
		});
	}
	if (status !== "waiting" && status !== "pending")
		return stop(state, "INVALID_SEQUENCE");
	if (revision !== cursor + 1) return stop(state, "INVALID_REVISION");
	if (!validBudget(state)) return stop(state, "INVALID_BUDGET");
	const current = { ...state, lastAt: now };
	if (event.type === "STOP") return stop(current, "STOPPED", "halted");
	if (event.type === "RATE_LIMIT") return stop(current, "RATE_LIMIT", "halted");
	if (event.type === "RECOVER" && status === "pending")
		return stop(current, "LOST", "halted");
	if (
		status === "waiting"
			? event.type !== "TICK" && event.type !== "RECOVER"
			: event.type !== "COMMIT"
	)
		return stop(state, "INVALID_SEQUENCE");
	if (now >= due(revision)) return stop(current, "LAG_LIMIT", "halted");
	if (event.type === "RECOVER" || now < due(cursor))
		return Object.freeze({ ...current, code: "WAIT" });
	if (event.type === "TICK")
		return Object.freeze({
			...current,
			status: "pending",
			code: "RESERVED",
			totals: Object.freeze({
				...totals,
				candlePosts: totals.candlePosts + products.length,
			}),
		});
	if (event.type !== "COMMIT") return stop(state, "INVALID_SEQUENCE");
	if (
		event.closeAt !== startAt + revision * intervalMs ||
		event.decisions !== products.length
	)
		return stop(current, "INVALID_BATCH");
	if (now !== event.closeAt + STOP_DAY.publicationDelayMs)
		return stop(current, "INVALID_TIME");
	if (!validReads(state, event)) return stop(current, "INVALID_BUDGET");
	const ended = revision === count;
	return Object.freeze({
		...current,
		status: ended ? "ended" : "waiting",
		code: ended ? "ENDED" : "COMMITTED",
		cursor: revision,
		publishedAt: event.publishedAt,
		dueAt: ended ? null : due(revision),
		totals: Object.freeze({
			candlePosts: totals.candlePosts,
			candleRows: candleRows(revision),
			decisions: revision * products.length,
			reads: totals.reads + event.reads,
			shared: totals.shared + event.shared,
		}),
	});
}
