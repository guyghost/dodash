import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import { ABC_EXPERIMENT } from "./paper-abc-experiment.calendar.js";
import { ABC_HOLDOUT } from "./paper-abc-holdout.js";
import { ABC_PILOT, initialPaperAbcPilot } from "./paper-abc-pilot.js";
import { BREAKOUT_HOLDOUT } from "./paper-breakout-holdout.js";
import type {
	PaperStopCampaignCode as Code,
	PaperStopCampaignCounters as Counters,
	PaperStopCampaignCoverage as Coverage,
	PaperStopCampaignEvent as Event,
	PaperStopCampaignState as State,
} from "./paper-stop-campaign.types.js";

export type * from "./paper-stop-campaign.types.js";

const runId = "STOP-C-20270303-v1";
const startAt = Date.UTC(2027, 2, 3),
	endAt = Date.UTC(2027, 2, 10);
const {
	products,
	intervalMs,
	warmup,
	initialUsdPerProduct,
	broker,
	portfolioRisk,
} = ABC_CONTINUOUS;
const archiveStart = startAt - warmup * intervalMs;
const count = (endAt - startAt) / intervalMs;
const firstClose = startAt + intervalMs;
const wakeDelayMs = 60_000,
	lagLimitMs = 900_000;
const firstDueAt = firstClose + wakeDelayMs,
	lastDueAt = endAt + wakeDelayMs;
const fastMs = 5000,
	slowMs = 15000;
const maxFastPerBatch = (products.length * intervalMs) / fastMs,
	maxSlowPerBatch = (products.length * intervalMs) / slowMs;
const maxCandlePosts = count * products.length,
	maxL2Reads = count * maxFastPerBatch;
const candleRows = (cursor: number) =>
	cursor === 0 ? 0 : products.length * (warmup + 1 + 2 * (cursor - 1));
export const STOP_CAMPAIGN = Object.freeze({
	runId,
	localId: `LOCAL-${runId}`,
	version: "P2.0z-v1",
	mode: "PAPER_ONLY",
	transport: "SYNTHETIC",
	arm: "C",
	strategy: ABC_CONTINUOUS.arms.C,
	products,
	initialUsdPerProduct,
	broker,
	portfolioRisk,
	indicators: ABC_PILOT.indicators,
	numericProfile: ABC_PILOT.numericProfile,
	oracleSha256: ABC_PILOT.oracleSha256,
	observers: Object.freeze({ FAST_5: fastMs, FAST_15: slowMs }),
	archiveStart,
	startAt,
	endAt,
	firstClose,
	intervalMs,
	warmup,
	count,
	wakeDelayMs,
	lagLimitMs,
	firstDueAt,
	lastDueAt,
	maxFastPerBatch,
	maxSlowPerBatch,
	maxL2PerMinute: (products.length * 60_000) / fastMs,
	maxCandlePosts,
	maxCandleRows: candleRows(count),
	maxL2Reads,
} as const);
const disjoint = [
	BREAKOUT_HOLDOUT,
	ABC_HOLDOUT,
	ABC_EXPERIMENT,
	ABC_CONTINUOUS,
].every((other) => archiveStart >= other.endAt || endAt <= other.archiveStart);
const time = (n: number) =>
	Number.isSafeInteger(n) && n >= 0 && n <= 8_640_000_000_000_000;

/** Candidat canonique pour empreinte externe ; aucune preuve ni autorisation héritée. */
export function preparePaperStopCampaign(now: number) {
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
		candidate: JSON.stringify(STOP_CAMPAIGN),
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
const empty = Object.freeze({ eligible: 0, attempts: 0, valid: 0 });
export function initialPaperStopCampaign(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		cursor: 0,
		dueAt: null,
		lastAt: null,
		totals: Object.freeze({
			candlePosts: 0,
			candleRows: 0,
			decisions: 0,
			fast: empty,
			slow: empty,
		}),
	});
}
function counters(c: Counters, max: number) {
	return (
		!!c &&
		Number.isSafeInteger(c.eligible) &&
		Number.isSafeInteger(c.attempts) &&
		Number.isSafeInteger(c.valid) &&
		c.valid >= 0 &&
		c.valid <= c.attempts &&
		c.attempts <= c.eligible &&
		c.eligible <= max
	);
}
function coverage(value: Coverage, batches: number) {
	if (!value) return false;
	const { fast, slow } = value;
	// Chaque classe lente est un sous-ensemble de la même classe rapide.
	return (
		counters(fast, batches * maxFastPerBatch) &&
		counters(slow, batches * maxSlowPerBatch) &&
		slow.valid <= fast.valid &&
		slow.attempts - slow.valid <= fast.attempts - fast.valid &&
		slow.eligible - slow.attempts <= fast.eligible - fast.attempts &&
		fast.eligible - slow.eligible <=
			batches * (maxFastPerBatch - maxSlowPerBatch)
	);
}
function add(a: Counters, b: Counters): Counters {
	return Object.freeze({
		eligible: a.eligible + b.eligible,
		attempts: a.attempts + b.attempts,
		valid: a.valid + b.valid,
	});
}
const due = (cursor: number) => firstDueAt + cursor * intervalMs;
function validBudget({ cursor, totals, status, dueAt, lastAt }: State) {
	const reserved = status === "pending" ? 1 : 0;
	return (
		Number.isSafeInteger(cursor) &&
		cursor >= 0 &&
		cursor < count &&
		dueAt === due(cursor) &&
		lastAt !== null &&
		time(lastAt) &&
		(!reserved || lastAt >= dueAt) &&
		coverage(totals, cursor) &&
		totals.candlePosts === (cursor + reserved) * products.length &&
		totals.candleRows === candleRows(cursor) &&
		totals.decisions === cursor * products.length
	);
}
function stop(
	state: State,
	code: Code,
	status: "failed" | "halted" = "failed",
): State {
	return Object.freeze({ ...state, status, code, dueAt: null });
}
export function resolvePaperStopCampaign(state: State, event: Event): State {
	if (state.status === "ended") return state;
	if (state.status === "failed" || state.status === "halted")
		return event.type === "RESET"
			? Object.freeze({ ...state, status: "idle", code: "RESET" })
			: state;
	if (event.type === "ARM")
		return Object.freeze({ ...state, code: "NOT_AUTHORIZED" });
	if (event.type === "RESET") return stop(state, "INVALID_SEQUENCE");
	const { now, revision, runId } = event;
	if (runId !== STOP_CAMPAIGN.localId) return stop(state, "INVALID_IDENTITY");
	if (!time(now) || (state.lastAt !== null && now < state.lastAt))
		return stop(state, "INVALID_TIME");
	const { cursor, totals, status } = state;
	if (event.type === "SIMULATE") {
		if (status !== "idle") return stop(state, "INVALID_SEQUENCE");
		if (state.lastAt !== null) return stop(state, "JOURNAL_USED");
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
	if (status === "waiting" && event.type === "TICK") {
		if (now < due(cursor)) return Object.freeze({ ...current, code: "WAIT" });
		if (now >= due(cursor) + lagLimitMs)
			return stop(current, "LAG_LIMIT", "halted");
		return Object.freeze({
			...current,
			status: "pending",
			code: "RESERVED",
			totals: Object.freeze({
				...totals,
				candlePosts: totals.candlePosts + products.length,
			}),
		});
	}
	if (status !== "pending") return stop(state, "INVALID_SEQUENCE");
	if (event.type === "LOST" || event.type === "RATE_LIMIT")
		return stop(current, event.type, "halted");
	if (event.type !== "COMMIT") return stop(state, "INVALID_SEQUENCE");
	if (now >= due(cursor) + lagLimitMs)
		return stop(current, "LAG_LIMIT", "halted");
	if (!coverage(event.coverage, 1)) return stop(current, "INVALID_COVERAGE");
	const ended = revision === count;
	return Object.freeze({
		...current,
		status: ended ? "ended" : "waiting",
		code: ended ? "ENDED" : "COMMITTED",
		cursor: revision,
		dueAt: ended ? null : due(revision),
		totals: Object.freeze({
			candlePosts: totals.candlePosts,
			candleRows: candleRows(revision),
			decisions: revision * products.length,
			fast: add(totals.fast, event.coverage.fast),
			slow: add(totals.slow, event.coverage.slow),
		}),
	});
}
