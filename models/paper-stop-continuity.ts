import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import type {
	PaperStopContinuityEvent as Event,
	PaperStopContinuityFailure as Failure,
	PaperStopContinuityPosition as Position,
	PaperStopContinuityState as State,
	PaperStopContinuityTrack as Track,
} from "./paper-stop-continuity.types.js";
import { STOP_DAY } from "./paper-stop-day.js";
import {
	resolvePaperStopHandoff,
	STOP_HANDOFF_DELAY_MS,
} from "./paper-stop-handoff.js";
import { resolvePaperStopMarket } from "./paper-stop-market.js";
import {
	initialPaperStopObserver,
	type PaperStopObserverEvent,
	resolvePaperStopObserver,
} from "./paper-stop-observer.js";

export type * from "./paper-stop-continuity.types.js";

type Publication = Extract<Event, { type: "PUBLISH" }>;
type Frame = Extract<Event, { type: "MISS" | "BOOK" }>;
type Sample = Extract<PaperStopObserverEvent, { type: "SAMPLE" | "MISS" }>;
const { intervalMs, products } = ABC_CONTINUOUS;
const fastMs = 5000,
	slowMs = 15000;
const time = (value: number) => Number.isSafeInteger(value) && value >= 0;
const positive = (value: number) => Number.isFinite(value) && value > 0;
const empty: Track = Object.freeze({
	samples: 0,
	misses: 0,
	contact: null,
	nextAt: null,
});
function fail(state: State, code: Failure): State {
	return Object.freeze({ ...state, status: "failed", code });
}
export function initialPaperStopContinuity(productId: string): State {
	const state: State = Object.freeze({
		productId,
		status: "idle",
		code: "IDLE",
		revision: 0,
		closeAt: null,
		publishedAt: null,
		endAt: null,
		position: null,
		lastAt: null,
		lastBookAt: null,
		missingPublication: false,
		fast: empty,
		slow: empty,
	});
	return products.some((id) => id === productId)
		? state
		: fail(state, "IDENTITY_MISMATCH");
}
export function nextPaperStopContinuitySlot(state: State): number | null {
	if (state.status !== "watching") return null;
	const a = state.fast.nextAt,
		b = state.slow.nextAt;
	return a === null ? b : b === null ? a : Math.min(a, b);
}
function diagnostic(state: State): State {
	if (
		state.status !== "watching" ||
		nextPaperStopContinuitySlot(state) !== null
	)
		return Object.freeze(state);
	const both = state.fast.contact && state.slow.contact;
	const missingPublication =
		!both && state.closeAt! + intervalMs < state.endAt!;
	return Object.freeze({
		...state,
		missingPublication,
		code: both
			? "CONTACT"
			: missingPublication
				? "MISSING_PUBLICATION"
				: "EXHAUSTED",
	});
}
// Une publication ou réponse tardive ne rend jamais éligible un créneau passé.
function skip(
	track: Track,
	until: number,
	cadence: number,
	endAt: number,
): Track {
	const { nextAt } = track;
	if (nextAt === null || nextAt >= until) return track;
	const missed = Math.ceil((Math.min(until, endAt) - nextAt) / cadence);
	const next = nextAt + missed * cadence;
	return Object.freeze({
		...track,
		misses: track.misses + missed,
		nextAt: next < endAt ? next : null,
	});
}
function same(a: Position, b: Position) {
	return (
		a.side === b.side &&
		a.quantity === b.quantity &&
		a.enteredAt === b.enteredAt
	);
}
function publish(
	state: State,
	event: Publication,
	windows: 2 | 4 | "DAY",
	dispatchDelay: number,
): State {
	const { closeAt, publishedAt, revision, position: p } = event;
	if (!time(revision) || revision === 0) return fail(state, "INVALID_REVISION");
	if (
		!time(closeAt) ||
		closeAt % intervalMs !== 0 ||
		!time(publishedAt) ||
		publishedAt < closeAt ||
		publishedAt >= closeAt + intervalMs
	)
		return fail(state, "INVALID_TIME");
	if (
		p !== null &&
		(!p ||
			(p.side !== "LONG" && p.side !== "SHORT") ||
			!positive(p.quantity) ||
			!positive(p.stop) ||
			!time(p.enteredAt) ||
			p.enteredAt > closeAt + 1 ||
			p.enteredAt > publishedAt)
	)
		return fail(state, "INVALID_POSITION");
	const old = state.position;
	if (revision === state.revision) {
		const identical =
			p === null
				? old === null
				: old !== null && same(old, p) && old.stop === p.stop;
		return identical &&
			closeAt === state.closeAt &&
			publishedAt === state.publishedAt
			? state
			: fail(state, "INVALID_REVISION");
	}
	if (
		windows === "DAY" &&
		(revision > STOP_DAY.count ||
			closeAt !== STOP_DAY.startAt + revision * intervalMs ||
			publishedAt !== closeAt + STOP_DAY.publicationDelayMs ||
			(state.revision === 0 && revision !== 1) ||
			(state.endAt !== null && state.endAt !== STOP_DAY.endAt))
	)
		return fail(state, "INVALID_REVISION");
	const endAt =
		state.endAt ??
		(windows === "DAY" ? STOP_DAY.endAt : closeAt + windows * intervalMs);
	if (!time(endAt)) return fail(state, "INVALID_TIME");
	if (
		state.closeAt !== null &&
		(revision !== state.revision + 1 ||
			closeAt !== state.closeAt + intervalMs ||
			(windows === "DAY" ? closeAt > endAt : closeAt >= endAt))
	)
		return fail(state, "INVALID_REVISION");
	if (state.lastAt !== null && publishedAt < state.lastAt)
		return fail(state, "INVALID_TIME");
	if (p && old) {
		if (!same(old, p)) return fail(state, "INVALID_POSITION");
		if (p.side === "LONG" ? p.stop < old.stop : p.stop > old.stop)
			return fail(state, "INVALID_STOP");
	}
	const start = (track: Track, cadence: number): Track => {
		if (!old) {
			const first =
				closeAt + Math.ceil((publishedAt - closeAt) / cadence) * cadence;
			return p && first < endAt
				? Object.freeze({ ...empty, nextAt: first })
				: empty;
		}
		// Seuls les départs strictement antérieurs sont perdus. Si la position
		// est révoquée, le créneau non envoyé est annulé, sans trou.
		const advanced = skip(track, publishedAt - dispatchDelay, cadence, endAt);
		return p ? advanced : Object.freeze({ ...advanced, nextAt: null });
	};
	const position =
		p &&
		Object.freeze({
			side: p.side,
			quantity: p.quantity,
			stop: p.stop,
			enteredAt: p.enteredAt,
		});
	return diagnostic({
		...state,
		revision,
		closeAt,
		publishedAt,
		position,
		endAt,
		lastAt: publishedAt,
		missingPublication: false,
		status: p ? "watching" : "flat",
		code: p ? "WATCHING" : "FLAT",
		fast: start(state.fast, fastMs),
		slow: start(state.slow, slowMs),
	});
}

/** P2.0r résout le contact ; le relais fournit sa propre échéance, sans faux CLOSE. */
function advance(
	state: State,
	track: Track,
	cadenceMs: number,
	input: Sample,
): Track | null {
	if (track.nextAt !== input.requestAt) return track;
	const position = state.position!;
	const observer = resolvePaperStopObserver(
		{
			...initialPaperStopObserver(),
			status: "watching",
			code: "WATCHING",
			position: {
				...position,
				productId: state.productId,
				publishedAt: state.publishedAt!,
			},
			start: state.closeAt!,
			endAt: state.endAt!,
			cadenceMs,
			nextAt: track.nextAt,
			misses: track.misses,
			samples: track.samples,
			lastBookAt: state.lastBookAt,
			lastReceivedAt: state.lastAt,
		},
		input,
	);
	if (observer.status === "failed") return null;
	const { nextAt, samples, misses, contact } = observer;
	return Object.freeze({
		nextAt,
		samples,
		misses,
		contact:
			contact &&
			Object.freeze({
				...contact,
				stop: position.stop,
				revision: state.revision,
			}),
	});
}
function observe(state: State, event: Frame, dispatchDelay: number): State {
	if (event.revision !== state.revision) return fail(state, "INVALID_REVISION");
	const { productId, slotAt } = event;
	if (!time(slotAt) || slotAt !== nextPaperStopContinuitySlot(state))
		return fail(state, "INVALID_SLOT");
	const dispatchAt = slotAt + dispatchDelay;
	let lastAt = dispatchAt,
		lastBookAt = state.lastBookAt;
	let discarded = false;
	if (dispatchDelay) {
		if (
			dispatchAt < state.lastAt! ||
			(event.type === "BOOK" &&
				(event.sentAt !== dispatchAt || !time(event.receivedAt)))
		)
			return fail(state, "INVALID_TIME");
		const publishedAt = state.publishedAt! + intervalMs;
		const disposition = resolvePaperStopHandoff({
			slotAt,
			publishedAt,
			renewed: true,
			receivedAt: event.type === "BOOK" ? event.receivedAt : null,
		});
		if (disposition !== "BEFORE" && disposition !== "MISS")
			return fail(state, "INVALID_TIME");
		// En vol à la frontière : la réponse est écartée, sans relance.
		discarded = disposition === "MISS" && event.type === "BOOK";
		if (discarded) lastAt = Math.min(publishedAt, STOP_DAY.endAt);
	}
	let input: Sample = { type: "MISS", productId, requestAt: slotAt };
	if (event.type === "BOOK" && !discarded) {
		const { raw, sentAt, receivedAt } = event;
		if (
			!time(sentAt) ||
			!time(receivedAt) ||
			sentAt < slotAt ||
			receivedAt < sentAt
		)
			return fail(state, "INVALID_TIME");
		lastAt = receivedAt;
		const market = resolvePaperStopMarket({
			coin: productId.slice(0, -4),
			slotAt,
			sentAt,
			receivedAt,
			previousBookAt: lastBookAt,
			raw,
			quantity: null,
		});
		if (!market.ok && market.code === "INVALID_COIN")
			return fail(state, "IDENTITY_MISMATCH");
		if (market.ok && market.bookAt >= state.publishedAt!) {
			lastBookAt = market.bookAt;
			input = {
				type: "SAMPLE",
				requestAt: slotAt,
				productId,
				receivedAt,
				bookAt: market.bookAt,
				book: market.book,
			};
		}
	}
	const fast = advance(state, state.fast, fastMs, input),
		slow = advance(state, state.slow, slowMs, input);
	if (!fast || !slow) return fail(state, "NUMERIC_RANGE");
	return diagnostic({
		...state,
		lastAt,
		lastBookAt,
		code: input.type === "MISS" ? "MISSED" : "WATCHING",
		fast: skip(fast, lastAt - dispatchDelay, fastMs, state.endAt!),
		slow: skip(slow, lastAt - dispatchDelay, slowMs, state.endAt!),
	});
}
export function resolvePaperStopContinuity(state: State, event: Event): State {
	return resolveBoundedPaperStopContinuity(state, event, 2);
}

/** @internal Seul le relais isolé P2.1a utilise quatre fenêtres. */
export function resolveBoundedPaperStopContinuity(
	state: State,
	event: Event,
	windows: 2 | 4,
): State {
	return resolveWindows(state, event, windows);
}

// The last publication settles C after the observation cutoff. Keep this
// bound private so neither historical API can extend an existing session.
export function resolveDayStopContinuity(state: State, event: Event): State {
	return resolveWindows(state, event, "DAY");
}
export function resolveHandoffStopContinuity(
	state: State,
	event: Event,
): State {
	return resolveWindows(state, event, "DAY", STOP_HANDOFF_DELAY_MS);
}
function resolveWindows(
	state: State,
	event: Event,
	windows: 2 | 4 | "DAY",
	dispatchDelay = 0,
): State {
	if (state.status === "failed" || state.status === "halted")
		return event.type === "RESET"
			? initialPaperStopContinuity(state.productId)
			: state;
	if (event.type === "HALT")
		return Object.freeze({ ...state, status: "halted", code: "HALTED" });
	if (event.type === "RESET") return fail(state, "INVALID_SEQUENCE");
	if (event.productId !== state.productId)
		return fail(state, "IDENTITY_MISMATCH");
	if (event.type === "PUBLISH")
		return publish(state, event, windows, dispatchDelay);
	if (event.type === "BOOK" || event.type === "MISS")
		return observe(state, event, dispatchDelay);
	return fail(state, "INVALID_SEQUENCE");
}
