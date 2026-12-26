import { depthExits, verifyDepthFills } from "./paper-stop-depth-accounting.js";
import { resolvePaperStopMarket } from "./paper-stop-market.js";
import {
	lateSale,
	publication,
	relayClose,
	relayStep,
	sameJson,
	snapshot,
} from "./paper-stop-market-relay.book.js";
import type {
	StopMarketRelayBook as Book,
	StopMarketRelayEvent as Event,
	StopMarketRelayState as State,
	StopMarketRelaySlot,
} from "./paper-stop-market-relay.types.js";
import { resolvePaperStopObserver } from "./paper-stop-observer.js";

export { publication as marketRelayPublication };

const digest = (v: string) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
export function initialStopMarketRelay(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		sessionId: "",
		book: null,
		hash: "",
		generation: 0,
		revision: 0,
		closeAt: 0,
		publishedAt: 0,
		lastAt: 0,
		nextAt: null,
		observer: null,
		inFlight: null,
		token: null,
		fill: null,
		exit: null,
		settledBook: null,
		candidate: null,
		candidateHash: null,
		rejected: false,
	});
}
function change(s: State, code: State["code"], patch: Partial<State>): State {
	return Object.freeze({ ...s, ...patch, code });
}
function fail(
	s: State,
	code: Extract<Event, { type: "FAIL" }>["code"] = "INVALID_SEQUENCE",
) {
	return change(s, code, { status: "failed" });
}
const halt = (
	s: State,
	code:
		| "CONFLICT"
		| "INCOMPLETE"
		| "INSUFFICIENT_DEPTH"
		| "STOP"
		| "UNSUPPORTED_BOOK"
		| "UNCERTAIN",
) => change(s, code, { status: "halted", nextAt: null });
function start(s: State, e: Extract<Event, { type: "START" }>) {
	if (e.now !== relayClose + 73205) return fail(s, "INVALID_TIME");
	if (
		typeof e.sessionId !== "string" ||
		!/^[A-Za-z0-9_-]{1,64}$/.test(e.sessionId) ||
		![e.hash, e.traceHash, e.checkpointHash, e.sourceHash].every(digest)
	)
		return fail(s, "INVALID_SOURCE");
	const step = snapshot(e.step),
		parsed = step && relayStep(step, null);
	if (!step || !parsed) return fail(s, "INVALID_BOOK");
	const base = {
		...s,
		sessionId: e.sessionId,
		generation: 1,
		book: step.book,
		hash: e.hash,
		revision: 12,
		closeAt: relayClose,
		publishedAt: e.now,
	};
	const all = Object.values(parsed.observers);
	if (
		parsed.unsupported ||
		all.length > 1 ||
		Object.values(parsed.pockets).some((p) => p.pending !== null)
	)
		return halt(base, "UNSUPPORTED_BOOK");
	// La fin du suivi n'est pas la clôture : seule la publication 14 le termine.
	const observer = all[0]
		? Object.freeze({ ...all[0], endAt: relayClose + 710000 })
		: null;
	return change(base, "STARTED", {
		status: "watching",
		observer,
		nextAt: observer?.nextAt ?? null,
	});
}
function observe(
	s: State,
	e: Extract<Event, { type: "RESERVE" | "BOOK" | "MISS" }>,
) {
	const {
			productId,
			slotAt,
			enteredAt,
			generation,
			revision,
			parentHash,
			now,
		} = e,
		o = s.observer,
		p = o?.position;
	if (
		!p ||
		!o ||
		!s.book ||
		s.nextAt === null ||
		p.productId !== productId ||
		enteredAt !== p.enteredAt ||
		generation !== s.generation ||
		revision !== s.revision ||
		parentHash !== s.hash ||
		!time(slotAt) ||
		slotAt % 5000 !== 0 ||
		slotAt < s.nextAt ||
		now < slotAt
	)
		return fail(s);
	if (slotAt > s.nextAt) return halt(s, "INCOMPLETE");
	const key: StopMarketRelaySlot = {
		productId,
		slotAt,
		enteredAt,
		generation,
		revision,
		parentHash,
	};
	if (e.type === "RESERVE") {
		if (s.inFlight) return fail(s);
		if (now > slotAt + 500) return halt(s, "INCOMPLETE");
		return change(s, "RESERVED", {
			inFlight: Object.freeze({ ...key, reservedAt: now }),
		});
	}
	if (!s.inFlight) return fail(s);
	const { reservedAt, ...reserved } = s.inFlight;
	if (!sameJson(reserved, key)) return fail(s);
	const consumed = { ...s, inFlight: null };
	if (e.type === "MISS") return halt(consumed, "INCOMPLETE");
	const { sentAt, receivedAt, raw, fill } = e;
	if (
		!time(sentAt) ||
		!time(receivedAt) ||
		sentAt < reservedAt ||
		receivedAt < sentAt ||
		receivedAt > now
	)
		return fail(s, "INVALID_TIME");
	const m = resolvePaperStopMarket({
		coin: productId.slice(0, -4),
		slotAt,
		sentAt,
		receivedAt,
		previousBookAt: o.lastBookAt,
		raw,
		quantity: p.quantity,
	});
	if (!m.ok || m.bookAt < s.publishedAt) return halt(consumed, "INCOMPLETE");
	const observer = resolvePaperStopObserver(o, {
		type: "SAMPLE",
		requestAt: slotAt,
		productId,
		bookAt: m.bookAt,
		receivedAt,
		book: m.book,
	});
	const next = { ...consumed, observer, nextAt: observer.nextAt };
	if (observer.status === "failed" || observer.misses)
		return halt(next, "INCOMPLETE");
	if (!observer.contact)
		return fill === null
			? change(next, "BOOK", {})
			: fail(s, "INVALID_SETTLEMENT");
	if (observer.contact.vwap === null) return halt(next, "INSUFFICIENT_DEPTH");
	const observers = { [productId]: observer },
		exits = depthExits({ observers }),
		verified =
			fill &&
			verifyDepthFills({ pockets: s.book.pockets, observers, exits }, [fill]);
	if (verified?.code !== "READY") return fail(s, "INVALID_SETTLEMENT");
	const settledBook: Book = Object.freeze({
		...s.book,
		pockets: verified.pockets as Book["pockets"],
		equity: Object.freeze({
			...s.book.equity,
			[productId]: verified.fills[0]!.equity,
		}),
		exposure: Object.freeze({ ...s.book.exposure, [productId]: 0 }),
	});
	return change(next, "SOLD", {
		settledBook,
		fill: verified.fills[0]!,
		exit: exits[0]!,
		generation: s.generation + 1,
		rejected: receivedAt >= s.closeAt + 300000,
	});
}
function publish(s: State, e: Extract<Event, { type: "PUBLISH" }>) {
	if (
		s.status !== "ready" ||
		!s.token ||
		!sameJson(s.token, e.token) ||
		s.inFlight ||
		!digest(e.hash)
	)
		return fail(s);
	if (s.nextAt !== null && s.nextAt < e.now) return halt(s, "INCOMPLETE");
	const book = publication(s);
	if (!book) return halt(s, "CONFLICT");
	if (!sameJson(book, e.book))
		return fail(s, lateSale(s) ? "INVALID_SETTLEMENT" : "INVALID_STEP");
	const done = book.revision === 14,
		prior = s.observer,
		p = prior?.position,
		protection = p && book.pockets[p.productId]?.protection;
	const observer =
		!done && prior && p && protection
			? Object.freeze({
					...prior,
					position: Object.freeze({
						...p,
						stop: protection.stopLossPrice,
						publishedAt: e.now,
					}),
				})
			: null;
	return change(s, "PUBLISHED", {
		status: done ? "verifying" : "watching",
		observer,
		nextAt: observer?.nextAt ?? null,
		revision: book.revision,
		closeAt: book.closeAt,
		publishedAt: e.now,
		generation: s.generation + 1,
		book,
		hash: e.hash,
		token: null,
		rejected: lateSale(s),
	});
}
export function resolveStopMarketRelay(state: State, event: Event): State {
	const { now, type } = event;
	if (["ended", "failed", "halted"].includes(state.status))
		return type === "RESET" && time(now) ? initialStopMarketRelay() : state;
	if (!time(now) || now < state.lastAt) return fail(state, "INVALID_TIME");
	const s = { ...state, lastAt: now };
	if (type === "STOP") return halt(s, "STOP");
	if (type === "FAIL")
		return fail(
			s,
			[
				"INVALID_SOURCE",
				"INVALID_BOOK",
				"INVALID_TIME",
				"INVALID_SEQUENCE",
				"INVALID_SETTLEMENT",
				"INVALID_STEP",
				"INVALID_JOURNAL",
				"EXPIRED",
				"MISMATCH",
			].includes(event.code)
				? event.code
				: "INVALID_JOURNAL",
		);
	if (s.status === "idle") return type === "START" ? start(s, event) : fail(s);
	if (type === "RECOVER")
		return s.inFlight || s.status === "computing"
			? halt(s, "UNCERTAIN")
			: Object.freeze(s);
	if (s.status === "verifying")
		return type !== "VERIFIED"
			? fail(s)
			: event.hash === s.hash
				? change(s, "MATCH", { status: "ended" })
				: fail(s, "MISMATCH");
	const beginAt = s.closeAt + 360000;
	if (now >= s.closeAt + 410000 || (s.status === "watching" && now > beginAt))
		return fail(s, "EXPIRED");
	if (s.status === "watching" && now === beginAt && type !== "BEGIN")
		return fail(s);
	if (type === "RESERVE" || type === "BOOK" || type === "MISS")
		return observe(s, event);
	if (type === "BEGIN") {
		if (s.status !== "watching" || s.inFlight) return fail(s);
		if (now !== beginAt) return fail(s, "INVALID_TIME");
		if (!digest(event.connectorHash)) return fail(s, "INVALID_SOURCE");
		if (s.nextAt !== null && s.nextAt < now) return halt(s, "INCOMPLETE");
		const token = Object.freeze({
			sessionId: s.sessionId,
			revision: s.revision + 1,
			generation: s.generation,
			parentHash: s.hash,
			connectorHash: event.connectorHash,
		});
		return change(s, "BEGUN", {
			status: "computing",
			token,
			candidate: null,
			candidateHash: null,
			rejected: lateSale(s),
		});
	}
	if (type === "RESULT") {
		if (s.status !== "computing" || !s.token || !sameJson(s.token, event.token))
			return fail(s);
		const candidate = snapshot(event.step);
		if (!digest(event.hash) || !candidate || !relayStep(candidate, s.book))
			return fail(s, "INVALID_STEP");
		return change(s, "READY", {
			status: "ready",
			candidate,
			candidateHash: event.hash,
		});
	}
	return type === "PUBLISH" ? publish(s, event) : fail(s);
}
