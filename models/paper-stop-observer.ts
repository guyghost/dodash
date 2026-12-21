import { consumeP7Depth } from "./p7-prospective-pricing.js";
import { isP7DepthBook } from "./p7-prospective-quote.js";

export type PaperStopObserverPosition = Readonly<{
	productId: string;
	side: "LONG" | "SHORT";
	quantity: number;
	stop: number;
	enteredAt: number;
	publishedAt: number;
}>;
export type PaperStopObserverEvent =
	| {
			type: "START";
			start: number;
			cadenceMs: number;
			position: PaperStopObserverPosition | null;
	  }
	| {
			type: "SAMPLE";
			productId: string;
			requestAt: number;
			bookAt: number;
			receivedAt: number;
			book: unknown;
	  }
	| { type: "MISS"; productId: string; requestAt: number }
	| {
			type: "CLOSE";
			productId: string;
			closeAt: number;
			close: number;
			baselineStop: boolean;
	  }
	| { type: "HALT" }
	| { type: "RESET" };

type Failure =
	| "INVALID_SEQUENCE"
	| "INVALID_WINDOW"
	| "INVALID_POSITION"
	| "INVALID_GRID"
	| "INVALID_TIME"
	| "INVALID_BOOK"
	| "INVALID_CLOSE"
	| "IDENTITY_MISMATCH"
	| "NUMERIC_RANGE";
export type PaperStopObserverContact = Readonly<{
	requestAt: number;
	bookAt: number;
	receivedAt: number;
	ageMs: number;
	roundTripMs: number;
	bid: number;
	ask: number;
	quantity: number;
	misses: number;
	vwap: number | null;
	slippageBps: number | null;
}>;
export type PaperStopObserverState = Readonly<{
	status: "idle" | "watching" | "contact" | "ended" | "halted" | "failed";
	code:
		| Failure
		| "IDLE"
		| "WATCHING"
		| "MISSED"
		| "CONTACT"
		| "INSUFFICIENT_DEPTH"
		| "OBSERVED"
		| "NO_CONTACT"
		| "INCOMPLETE"
		| "FLAT"
		| "HALTED";
	position: PaperStopObserverPosition | null;
	start: number;
	endAt: number;
	cadenceMs: number;
	nextAt: number | null;
	lastBookAt: number | null;
	lastReceivedAt: number | null;
	samples: number;
	misses: number;
	complete: boolean;
	contact: PaperStopObserverContact | null;
	baselinePrice: number | null;
	netDelta: number | null;
}>;

type State = PaperStopObserverState;
type Event = PaperStopObserverEvent;
const windowMs = 300_000;
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
const positive = (n: number) => Number.isFinite(n) && n > 0;
function fail(state: State, code: Failure): State {
	return Object.freeze({
		...state,
		status: "failed",
		code,
		nextAt: null,
		complete: false,
	});
}

function startWindow(
	state: State,
	{ start, cadenceMs, position: p }: Extract<Event, { type: "START" }>,
): State {
	if (p === null)
		return Object.freeze({ ...state, status: "ended", code: "FLAT" });
	const endAt = start + windowMs;
	if (
		!time(start) ||
		start % windowMs !== 0 ||
		!time(endAt) ||
		(cadenceMs !== 5000 && cadenceMs !== 15000)
	)
		return fail(state, "INVALID_WINDOW");
	if (
		!p ||
		!["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"].includes(p.productId) ||
		(p.side !== "LONG" && p.side !== "SHORT") ||
		!positive(p.quantity) ||
		!positive(p.stop) ||
		!time(p.enteredAt) ||
		!time(p.publishedAt) ||
		p.enteredAt > p.publishedAt ||
		p.publishedAt < start ||
		p.publishedAt >= endAt
	)
		return fail(state, "INVALID_POSITION");
	const { productId, side, quantity, stop, enteredAt, publishedAt } = p;
	const position = Object.freeze({
		productId,
		side,
		quantity,
		stop,
		enteredAt,
		publishedAt,
	});
	const first =
		start + Math.ceil((publishedAt - start) / cadenceMs) * cadenceMs;
	return Object.freeze({
		...state,
		status: "watching",
		code: "WATCHING",
		position,
		start,
		endAt,
		cadenceMs,
		nextAt: first < endAt ? first : null,
	});
}

function observe(
	state: State,
	event: Extract<Event, { type: "SAMPLE" | "MISS" }>,
): State {
	const { nextAt, cadenceMs, endAt, lastBookAt } = state;
	const { requestAt } = event;
	if (
		nextAt === null ||
		!time(requestAt) ||
		requestAt < nextAt ||
		requestAt >= endAt ||
		(requestAt - nextAt) % cadenceMs !== 0
	)
		return fail(state, "INVALID_GRID");
	const misses = state.misses + (requestAt - nextAt) / cadenceMs;
	const next = requestAt + cadenceMs;
	const advanced = {
		...state,
		lastReceivedAt:
			event.type === "SAMPLE" ? event.receivedAt : state.lastReceivedAt,
		nextAt: next < endAt ? next : null,
		misses,
	};
	const missed = (): State =>
		Object.freeze({ ...advanced, code: "MISSED", misses: misses + 1 });
	if (event.type === "MISS") return missed();
	const { book, bookAt, receivedAt } = event;
	const { side, stop, quantity, publishedAt } = state.position!;
	if (
		!time(bookAt) ||
		!time(receivedAt) ||
		bookAt < publishedAt ||
		bookAt > receivedAt ||
		receivedAt < requestAt ||
		receivedAt >= endAt ||
		(state.lastReceivedAt !== null && receivedAt < state.lastReceivedAt) ||
		(lastBookAt !== null && bookAt <= lastBookAt)
	)
		return fail(state, "INVALID_TIME");
	if (!isP7DepthBook(book)) return fail(state, "INVALID_BOOK");
	if ("productId" in book && book.productId !== event.productId)
		return fail(state, "IDENTITY_MISMATCH");
	const bid = book.bids[0]!.price,
		ask = book.asks[0]!.price;
	if (bid >= ask) return fail(state, "INVALID_BOOK");
	const ageMs = receivedAt - bookAt,
		roundTripMs = receivedAt - requestAt;
	if (ageMs > 2000 || roundTripMs > 2000) return missed();
	const valid = { ...advanced, samples: state.samples + 1, lastBookAt: bookAt };
	const long = side === "LONG";
	if (long ? bid > stop : ask < stop)
		return Object.freeze({ ...valid, code: "WATCHING" });
	const depth = consumeP7Depth(book, long ? "SELL" : "BUY", quantity);
	if (!depth.ok && depth.reason !== "INSUFFICIENT_DEPTH")
		return fail(state, "NUMERIC_RANGE");
	const vwap = depth.ok ? depth.vwap : null;
	const slippageBps =
		vwap === null ? null : ((long ? stop - vwap : vwap - stop) / stop) * 10_000;
	if (slippageBps !== null && !Number.isFinite(slippageBps))
		return fail(state, "NUMERIC_RANGE");
	const contact = Object.freeze({
		requestAt,
		bookAt,
		receivedAt,
		ageMs,
		roundTripMs,
		bid,
		ask,
		quantity,
		misses,
		vwap,
		slippageBps,
	});
	return Object.freeze({
		...valid,
		status: "contact",
		code: depth.ok ? "CONTACT" : "INSUFFICIENT_DEPTH",
		contact,
		nextAt: null,
		complete: misses === 0,
	});
}

function closeWindow(
	state: State,
	event: Extract<Event, { type: "CLOSE" }>,
): State {
	const { close, closeAt, baselineStop } = event;
	if (
		closeAt !== state.endAt ||
		!positive(close) ||
		typeof baselineStop !== "boolean"
	)
		return fail(state, "INVALID_CLOSE");
	const { contact, nextAt } = state;
	const misses =
		state.misses +
		(nextAt === null ? 0 : (state.endAt - nextAt) / state.cadenceMs);
	const complete = misses === 0 && state.samples > 0;
	const long = state.position!.side === "LONG";
	const baselinePrice = baselineStop ? close * (long ? 0.9998 : 1.0002) : null;
	if (baselinePrice !== null && !positive(baselinePrice))
		return fail(state, "NUMERIC_RANGE");
	let netDelta: number | null = null;
	if (baselinePrice !== null && contact && contact.vwap !== null) {
		// Le VWAP intègre déjà la profondeur ; seuls les frais de sortie restent à appliquer.
		const observed = contact.vwap * contact.quantity,
			reference = baselinePrice * contact.quantity;
		netDelta = long
			? (observed - reference) * (1 - 0.0006)
			: (reference - observed) * (1 + 0.0006);
		if (
			!positive(observed) ||
			!positive(reference) ||
			!Number.isFinite(netDelta)
		)
			return fail(state, "NUMERIC_RANGE");
	}
	const code = contact
		? contact.vwap === null
			? "INSUFFICIENT_DEPTH"
			: "OBSERVED"
		: complete
			? "NO_CONTACT"
			: "INCOMPLETE";
	return Object.freeze({
		...state,
		status: "ended",
		code,
		nextAt: null,
		misses,
		complete,
		baselinePrice,
		netDelta,
	});
}

export function resolvePaperStopObserver(state: State, event: Event): State {
	if (state.status === "idle")
		return event.type === "START" ? startWindow(state, event) : state;
	if (state.status !== "watching" && state.status !== "contact")
		return event.type === "RESET" ? initialPaperStopObserver() : state;
	if (event.type === "HALT")
		return Object.freeze({
			...state,
			status: "halted",
			code: "HALTED",
			nextAt: null,
		});
	if (event.type === "START" || event.type === "RESET")
		return fail(state, "INVALID_SEQUENCE");
	if (
		state.status === "contact" &&
		(event.type === "SAMPLE" || event.type === "MISS")
	)
		return state;
	if (event.productId !== state.position!.productId)
		return fail(state, "IDENTITY_MISMATCH");
	if (event.type === "CLOSE") return closeWindow(state, event);
	if (event.type === "SAMPLE" || event.type === "MISS")
		return observe(state, event);
	return fail(state, "INVALID_SEQUENCE");
}

export function initialPaperStopObserver(): PaperStopObserverState {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		position: null,
		start: 0,
		endAt: 0,
		cadenceMs: 0,
		nextAt: null,
		lastBookAt: null,
		lastReceivedAt: null,
		samples: 0,
		misses: 0,
		complete: false,
		contact: null,
		baselinePrice: null,
		netDelta: null,
	});
}
