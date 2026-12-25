import {
	initialPaperStopContinuity,
	resolvePaperStopContinuity,
} from "./paper-stop-continuity.js";
import type {
	StopInterlockEvent as Event,
	StopInterlockState as State,
} from "./paper-stop-interlock.types.js";

export function initialStopInterlock(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		generation: 0,
		token: null,
		relay: null,
		position: null,
		lastAt: null,
		exit: null,
	});
}
function fail(state: State, code: State["code"]): State {
	return Object.freeze({ ...state, status: "failed", code, token: null });
}
function monotone(state: State, at: number) {
	return Number.isSafeInteger(at) && at >= (state.lastAt ?? 0);
}

function publish(
	state: State,
	e: Extract<Event, { type: "PUBLISH" | "RESULT" }>,
): State {
	const current = state.relay;
	if (e.type === "PUBLISH") {
		if (current) {
			// Le relais reconnaît une publication strictement identique par référence.
			if (
				e.revision === current.revision &&
				resolvePaperStopContinuity(current, e) === current
			)
				return state;
			return fail(state, "INVALID_SEQUENCE");
		}
		if (!e.position) return fail(state, "INVALID_PUBLICATION");
	} else {
		if (!current || !e.token) return fail(state, "INVALID_SEQUENCE");
		if (state.status !== "computing") {
			if (
				state.generation === 2 &&
				e.token.generation === 1 &&
				e.token.revision === current.revision - 1 &&
				resolvePaperStopContinuity(current, { ...e, type: "PUBLISH" }) ===
					current
			)
				return state;
			return fail(state, "INVALID_SEQUENCE");
		}
		if (
			e.token.generation !== state.token?.generation ||
			e.token.revision !== state.token?.revision
		)
			return fail(state, "INVALID_TOKEN");
		if (e.revision !== current.revision + 1)
			return fail(state, "INVALID_PUBLICATION");
	}
	if (!monotone(state, e.publishedAt)) return fail(state, "INVALID_TIME");
	const relay = resolvePaperStopContinuity(
		current ?? initialPaperStopContinuity(e.productId),
		{ ...e, type: "PUBLISH" },
	);
	if (relay.status !== "watching" && relay.status !== "flat")
		return fail(state, "INVALID_PUBLICATION");
	return Object.freeze({
		...state,
		status: relay.status,
		code: relay.position ? "WATCHING" : "FLAT",
		relay,
		position: relay.position,
		lastAt: e.publishedAt,
		generation: state.generation + 1,
		token: null,
	});
}
function observe(
	state: State,
	e: Extract<Event, { type: "BOOK" | "MISS" }>,
): State {
	const current = state.relay;
	if (!current) return fail(state, "INVALID_SEQUENCE");
	if (e.productId !== current.productId) return fail(state, "INVALID_FRAME");
	if (e.generation !== state.generation) {
		// Une réponse annulée de la première publication ne consomme aucun créneau du nouveau stop.
		if (
			state.generation === 2 &&
			e.generation === 1 &&
			e.revision === current.revision - 1
		)
			return state;
		return fail(state, "INVALID_GENERATION");
	}
	const now = e.type === "BOOK" ? e.receivedAt : e.slotAt;
	if (!monotone(state, now)) return fail(state, "INVALID_TIME");
	const relay = resolvePaperStopContinuity(current, e);
	if (relay.status !== "watching") return fail(state, "INVALID_FRAME");
	const next = { ...state, relay, lastAt: now };
	const hit = relay.fast.contact;
	if (!hit)
		return Object.freeze({
			...next,
			code:
				relay.fast.misses > current.fast.misses
					? "MISSED"
					: state.token
						? "COMPUTING"
						: "WATCHING",
		});
	if (hit.vwap === null)
		return Object.freeze({
			...next,
			status: "halted",
			code: "INSUFFICIENT_DEPTH",
			token: null,
		});
	// La projection se ferme, sans réécrire la protection C ni son diagnostic.
	const exit = Object.freeze({
		...relay.position!,
		productId: relay.productId,
		revision: hit.revision,
		generation: state.generation,
		slotAt: hit.requestAt,
		bookAt: hit.bookAt,
		receivedAt: hit.receivedAt,
		vwap: hit.vwap,
	});
	return Object.freeze({
		...next,
		status: "closed",
		code: "CLOSED",
		generation: state.generation + 1,
		token: null,
		position: null,
		exit,
	});
}
export function resolveStopInterlock(state: State, event: Event): State {
	if (
		state.status !== "idle" &&
		state.status !== "watching" &&
		state.status !== "computing"
	)
		return state;
	switch (event.type) {
		case "PUBLISH":
		case "RESULT":
			return publish(state, event);
		case "BOOK":
		case "MISS":
			return observe(state, event);
		case "HALT":
		case "BEGIN": {
			if (!monotone(state, event.now)) return fail(state, "INVALID_TIME");
			if (event.type === "HALT")
				return Object.freeze({
					...state,
					status: "halted",
					code: "HALTED",
					lastAt: event.now,
					token: null,
				});
			if (state.status !== "watching" || state.generation !== 1 || !state.relay)
				return fail(state, "INVALID_SEQUENCE");
			const token = Object.freeze({
				revision: state.relay.revision,
				generation: state.generation,
			});
			return Object.freeze({
				...state,
				status: "computing",
				code: "COMPUTING",
				lastAt: event.now,
				token,
			});
		}
		default:
			return fail(state, "INVALID_SEQUENCE");
	}
}
