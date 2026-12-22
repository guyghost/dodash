import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import type {
	PaperStopCloudEvent as Event,
	PaperStopCloudState as State,
} from "./paper-stop-cloud.types.js";
import {
	initialPaperStopContinuity,
	nextPaperStopContinuitySlot,
	type PaperStopContinuityState as Relay,
	resolveBoundedPaperStopContinuity,
} from "./paper-stop-continuity.js";
import { resolvePaperStopMarket } from "./paper-stop-market.js";

export type * from "./paper-stop-cloud.types.js";

const windowMs = ABC_CONTINUOUS.intervalMs;
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
const fail = (state: State, code: State["code"]): State =>
	Object.freeze({ ...state, status: "failed", code });
export function initialPaperStopCloud(
	sessionId: string,
	productId: string,
): State {
	const relay = initialPaperStopContinuity(productId);
	const state: State = Object.freeze({
		sessionId,
		productId,
		status: "idle",
		code: "IDLE",
		relay,
		pending: null,
		invalidated: Object.freeze([]),
		closed: Object.freeze([]),
		attempts: 0,
		sharedAttempts: 0,
		lastAt: null,
		used: false,
	});
	return relay.status === "failed" ||
		typeof sessionId !== "string" ||
		!/^LOCAL-STOP-[A-Z0-9][A-Z0-9_-]{0,52}$/.test(sessionId)
		? fail(state, "IDENTITY_MISMATCH")
		: state;
}
function expiry(relay: Relay) {
	return relay.closeAt! + 2 * windowMs;
}
export function nextPaperStopCloudSlot(state: State): number | null {
	if (state.status !== "watching") return null;
	const slot = nextPaperStopContinuitySlot(state.relay);
	return slot !== null && slot < expiry(state.relay) ? slot : null;
}
function miss(relay: Relay, slotAt: number) {
	return resolveBoundedPaperStopContinuity(
		relay,
		{
			type: "MISS",
			productId: relay.productId,
			revision: relay.revision,
			slotAt,
		},
		4,
	);
}
// Borné à 240 créneaux, jamais de carnet de rattrapage ni de clôture artificielle.
function skip(relay: Relay, until: number) {
	let slot = nextPaperStopContinuitySlot(relay);
	while (slot !== null && slot < until) {
		relay = miss(relay, slot);
		slot = nextPaperStopContinuitySlot(relay);
	}
	return relay;
}
function gap(state: State, now: number): State {
	const relay = skip(state.relay, expiry(state.relay));
	return Object.freeze({
		...state,
		status: "halted",
		code: "MISSING_PUBLICATION",
		lastAt: now,
		pending: null,
		relay: Object.freeze({ ...relay, missingPublication: true }),
	});
}
function publish(
	state: State,
	event: Extract<Event, { type: "PUBLISH" }>,
): State {
	const { relay: old, pending } = state;
	if (state.status === "idle" && state.used) return fail(state, "SESSION_USED");
	if (event.revision === old.revision) {
		const check = resolveBoundedPaperStopContinuity(old, event, 4);
		return check === old ? state : fail(state, check.code);
	}
	if (
		!time(event.publishedAt) ||
		(state.lastAt !== null && event.publishedAt < state.lastAt)
	)
		return fail(state, "INVALID_TIME");
	if (old.closeAt !== null && event.publishedAt >= expiry(old))
		return gap(state, event.publishedAt);
	const relay = resolveBoundedPaperStopContinuity(
		pending ? miss(old, pending.slotAt) : old,
		event,
		4,
	);
	if (relay.status === "failed") return fail(state, relay.code);
	let closed = state.closed;
	if (old.position && !relay.position) {
		const position = old.position;
		const attempts =
			state.attempts - closed.reduce((n, c) => n + c.attempts, 0);
		const sharedAttempts =
			state.sharedAttempts - closed.reduce((n, c) => n + c.sharedAttempts, 0);
		closed = Object.freeze([
			...closed,
			Object.freeze({
				position,
				attempts,
				sharedAttempts,
				fast: relay.fast,
				slow: relay.slow,
			}),
		]);
	}
	return Object.freeze({
		...state,
		relay,
		closed,
		used: true,
		lastAt: event.publishedAt,
		pending: null,
		invalidated: pending
			? Object.freeze([...state.invalidated, pending])
			: state.invalidated,
		status: relay.status,
		code: relay.code,
	});
}
function slotEvent(
	state: State,
	event: Extract<Event, { slotAt: number }>,
): State {
	const { sessionId, productId, relay, pending } = state;
	const { slotAt, revision, type } = event;
	const result = type === "BOOK" || type === "UNAVAILABLE";
	if (
		result &&
		state.invalidated.some(
			(r) => r.revision === revision && r.slotAt === slotAt,
		)
	)
		return state;
	if (revision !== relay.revision) return fail(state, "INVALID_REVISION");
	if (
		result
			? state.status !== "pending" || !pending
			: state.status !== "watching"
	)
		return fail(state, "INVALID_SEQUENCE");
	if (
		!time(slotAt) ||
		slotAt !== nextPaperStopContinuitySlot(relay) ||
		(pending && pending.slotAt !== slotAt)
	)
		return fail(state, "INVALID_SLOT");
	if (state.lastAt !== null && slotAt < state.lastAt)
		return fail(state, "INVALID_TIME");
	if (slotAt >= expiry(relay)) return gap(state, slotAt);
	if (type === "RESERVE") {
		const sharedAttempts =
			state.sharedAttempts + Number(relay.slow.nextAt === slotAt);
		if (state.attempts >= 240 || sharedAttempts > 80)
			return fail(state, "INVALID_BUDGET");
		const key = JSON.stringify([sessionId, productId, slotAt]);
		return Object.freeze({
			...state,
			status: "pending",
			code: "RESERVED",
			lastAt: slotAt,
			attempts: state.attempts + 1,
			sharedAttempts,
			pending: Object.freeze({ key, revision, slotAt }),
		});
	}
	const next =
		type === "BOOK"
			? resolveBoundedPaperStopContinuity(relay, event, 4)
			: miss(relay, slotAt);
	if (next.status === "failed") return fail(state, next.code);
	if (type === "BOOK" && next.lastBookAt === relay.lastBookAt) {
		const market = resolvePaperStopMarket({
			...event,
			coin: productId.slice(0, -4),
			previousBookAt: relay.lastBookAt,
			quantity: null,
		});
		if (
			!market.ok &&
			(market.code === "INVALID_BOOK" ||
				market.code === "INVALID_TIME" ||
				market.code === "NUMERIC_RANGE")
		)
			return fail(state, market.code);
	}
	if (
		type === "BOOK" &&
		expiry(relay) <= relay.endAt! &&
		event.receivedAt >= expiry(relay)
	)
		return gap(state, event.receivedAt);
	return Object.freeze({
		...state,
		relay: next,
		pending: null,
		status: next.status,
		code: next.code,
		lastAt: next.lastAt,
	});
}
export function resolvePaperStopCloud(state: State, event: Event): State {
	if (state.status === "ended") return state;
	if (state.status === "failed" || state.status === "halted")
		return event.type === "RESET"
			? Object.freeze({
					...initialPaperStopCloud(state.sessionId, state.productId),
					used: true,
					code: "RESET",
				})
			: state;
	if (event.type === "RESET") return fail(state, "INVALID_SEQUENCE");
	if (
		event.sessionId !== state.sessionId ||
		event.productId !== state.productId
	)
		return fail(state, "IDENTITY_MISMATCH");
	if (event.type === "PUBLISH") return publish(state, event);
	if (
		event.type === "RESERVE" ||
		event.type === "MISS" ||
		event.type === "BOOK" ||
		event.type === "UNAVAILABLE"
	)
		return slotEvent(state, event);
	const { now, type } = event;
	if (!time(now) || (state.lastAt !== null && now < state.lastAt))
		return fail(state, "INVALID_TIME");
	const { relay, pending } = state;
	if (
		type === "STOP" ||
		type === "RATE_LIMIT" ||
		(type === "RECOVER" && pending)
	) {
		return Object.freeze({
			...state,
			status: "halted",
			code:
				type === "STOP"
					? "STOPPED"
					: type === "RECOVER"
						? "LOST"
						: "RATE_LIMIT",
			lastAt: now,
			pending: null,
			relay: pending ? miss(relay, pending.slotAt) : relay,
		});
	}
	if (!relay.endAt || pending || (type !== "END" && type !== "RECOVER"))
		return fail(state, "INVALID_SEQUENCE");
	if (type === "END" && now < relay.endAt) return fail(state, "INVALID_TIME");
	if (expiry(relay) <= relay.endAt && now >= expiry(relay))
		return gap(state, now);
	if (type === "END")
		return Object.freeze({
			...state,
			relay: skip(relay, relay.endAt),
			status: "ended",
			code: "ENDED",
			lastAt: now,
		});
	return Object.freeze({
		...state,
		relay: skip(relay, now),
		code: "RECOVERED",
		lastAt: now,
	});
}
