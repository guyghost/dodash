import {
	ABC_EXPERIMENT_LOCAL_ID,
	ABC_EXPERIMENT as grid,
} from "./paper-abc-experiment.calendar.js";
import { normalizePaperPositionProtection } from "./paper-position-protection.js";
import type {
	ParityRow,
	ParitySettlement,
} from "./paper-replay-parity.types.js";
import { resolvePaperStopMarket } from "./paper-stop-market.js";
import {
	initialPaperStopObserver,
	type PaperStopObserverContact,
	type PaperStopObserverEvent,
	type PaperStopObserverState,
	resolvePaperStopObserver,
} from "./paper-stop-observer.js";

type Identity = { runId: string; arm: string; revision: number };
type Publication = Identity & {
	type: "PUBLISH";
	row: ParityRow;
	publishedAt: number | null;
	close: number;
};
type Frame = Identity & { productId: string; slotAt: number } & (
		| { type: "BOOK"; sentAt: number; receivedAt: number; raw: unknown }
		| { type: "MISS" }
	);
export type PaperStopBridgeEvent =
	Publication | Frame | { type: "HALT" } | { type: "RESET" };
type Track = Readonly<{
	observer: PaperStopObserverState | null;
	contact:
		| (PaperStopObserverContact & Readonly<{ stop: number; revision: number }>)
		| null;
	misses: number;
	samples: number;
	complete: boolean;
}>;
type Entry = Readonly<{
	entryId: string;
	entryPrice: number;
	entryFee: number;
	enteredAt: number;
	side: "LONG" | "SHORT";
	quantity: number;
	missingPublication: boolean;
}>;
type Position = Entry &
	Readonly<{ stop: number; averagePrice: number; fast: Track; slow: Track }>;
type Result = Omit<Track, "observer"> & Readonly<{ netDelta: number | null }>;
type Summary = Entry &
	Readonly<{
		productId: string;
		exitId: string;
		exitPrice: number;
		exitFee: number;
		exitedAt: number;
		paperNet: number;
		fast: Result;
		slow: Result;
	}>;
export type PaperStopBridgeSummary = Summary;
type Failure =
	| "IDENTITY_MISMATCH"
	| "INVALID_REVISION"
	| "INVALID_PUBLICATION"
	| "INVALID_SETTLEMENT"
	| "INVALID_POSITION"
	| "INVALID_STOP"
	| "INVALID_SLOT"
	| "INVALID_BOOK"
	| "NUMERIC_RANGE"
	| "INVALID_SEQUENCE";
export type PaperStopBridgeState = Readonly<{
	status: "flat" | "open" | "failed" | "halted";
	code: Failure | "FLAT" | "OPEN" | "CLOSED" | "HALTED";
	productId: string;
	revision: number;
	publicationKey: string | null;
	lastBookAt: number | null;
	position: Position | null;
	summary: Summary | null;
}>;
type State = PaperStopBridgeState;
const positive = (n: number) => Number.isFinite(n) && n > 0;
function fail(state: State, code: Failure): State {
	return Object.freeze({ ...state, status: "failed", code, summary: null });
}
export function initialPaperStopBridge(productId: string): State {
	const state = Object.freeze({
		productId,
		status: "flat",
		code: "FLAT",
		revision: 0,
		publicationKey: null,
		position: null,
		summary: null,
		lastBookAt: null,
	} as const);
	return grid.products.some((id) => id === productId)
		? state
		: fail(state, "IDENTITY_MISMATCH");
}
export function nextPaperStopBridgeSlot(state: State): number | null {
	if (state.status !== "open" || !state.position) return null;
	const { fast, slow } = state.position;
	const a = fast.observer?.nextAt,
		b = slow.observer?.nextAt;
	return a == null ? (b ?? null) : b == null ? a : Math.min(a, b);
}
const empty: Track = Object.freeze({
	observer: null,
	contact: null,
	misses: 0,
	samples: 0,
	complete: true,
});
// Les compteurs sont cumulés ; CLOSE ajoute uniquement les créneaux restants.
function advance(
	track: Track,
	event: PaperStopObserverEvent,
	revision: number,
): Track {
	const previous = track.observer;
	if (!previous) return track;
	const observer = resolvePaperStopObserver(previous, event);
	const ended = observer.status === "ended";
	const contact =
		track.contact ??
		(observer.contact
			? Object.freeze({
					...observer.contact,
					stop: observer.position!.stop,
					revision,
				})
			: null);
	return Object.freeze({
		observer: ended ? null : observer,
		contact,
		misses: track.misses + observer.misses - previous.misses,
		samples: track.samples + observer.samples - previous.samples,
		complete:
			track.complete && (ended ? observer.complete : observer.misses === 0),
	});
}
function start(
	track: Track,
	entry: Entry,
	event: Publication,
	cadenceMs: number,
	stop: number,
): Track {
	if (track.contact) return track;
	if (event.publishedAt === null)
		return Object.freeze({ ...track, complete: false });
	const { productId, closeAt } = event.row;
	const { side, quantity, enteredAt } = entry;
	const observer = resolvePaperStopObserver(initialPaperStopObserver(), {
		type: "START",
		start: closeAt,
		cadenceMs,
		position: {
			productId,
			side,
			quantity,
			enteredAt,
			stop,
			publishedAt: event.publishedAt,
		},
	});
	return Object.freeze({ ...track, observer });
}
function observe(state: State, event: Frame): State {
	const { productId, revision, position } = state;
	if (event.productId !== productId) return fail(state, "IDENTITY_MISMATCH");
	if (event.revision !== revision) return fail(state, "INVALID_REVISION");
	const { slotAt } = event;
	if (
		!position ||
		!Number.isSafeInteger(slotAt) ||
		slotAt !== nextPaperStopBridgeSlot(state)
	)
		return fail(state, "INVALID_SLOT");
	let lastBookAt = state.lastBookAt;
	let input: PaperStopObserverEvent = {
		type: "MISS",
		productId,
		requestAt: slotAt,
	};
	if (event.type === "BOOK") {
		const { sentAt, receivedAt, raw } = event;
		const market = resolvePaperStopMarket({
			coin: productId.split("-")[0]!,
			slotAt,
			sentAt,
			receivedAt,
			previousBookAt: lastBookAt,
			raw,
			quantity: position.quantity,
		});
		if (!market.ok)
			return fail(
				state,
				market.code === "NUMERIC_RANGE" ? "NUMERIC_RANGE" : "INVALID_BOOK",
			);
		lastBookAt = market.bookAt;
		input = {
			type: "SAMPLE",
			productId,
			requestAt: slotAt,
			receivedAt,
			bookAt: lastBookAt,
			book: market.book,
		};
	}
	const step = (track: Track) =>
		track.observer?.nextAt === slotAt ? advance(track, input, revision) : track;
	const fast = step(position.fast),
		slow = step(position.slow);
	for (const t of [fast, slow])
		if (t.observer?.status === "failed")
			return fail(
				state,
				t.observer.code === "NUMERIC_RANGE" ? "NUMERIC_RANGE" : "INVALID_BOOK",
			);
	return Object.freeze({
		...state,
		lastBookAt,
		position: Object.freeze({ ...position, fast, slow }),
	});
}

type Fill = ParitySettlement & {
	price: number;
	fee: number;
	executedAt: number;
	quantity: number;
};
function settlement(row: ParityRow): Fill | null | "INVALID" {
	if (!Array.isArray(row.settlements)) return "INVALID";
	let fill: Fill | null = null;
	for (const s of row.settlements) {
		if (
			!s ||
			typeof s.clientOrderId !== "string" ||
			!s.clientOrderId.trim() ||
			(s.parentClose !== row.closeAt &&
				s.parentClose !== row.closeAt - grid.intervalMs)
		)
			return "INVALID";
		if (s.protection != null) {
			const anchor = normalizePaperPositionProtection(s.protection);
			if (
				!anchor ||
				anchor.side !== row.protection?.side ||
				anchor.enteredAt !== row.lastTradeAt ||
				anchor.averagePrice !== row.averagePrice
			)
				return "INVALID";
		}
		if (s.outcome !== "FILLED") {
			if (
				(s.outcome !== "EXPIRED" && s.outcome !== "CANCELLED") ||
				s.executedAt !== null ||
				s.price !== null ||
				s.fee !== null ||
				s.quantity !== null
			)
				return "INVALID";
			continue;
		}
		if (
			fill ||
			s.price === null ||
			!positive(s.price) ||
			s.quantity === null ||
			!positive(s.quantity) ||
			s.fee === null ||
			!Number.isFinite(s.fee) ||
			s.fee < 0 ||
			(s.executedAt !== row.closeAt && s.executedAt !== row.closeAt + 1) ||
			row.lastTradeAt !== s.executedAt
		)
			return "INVALID";
		fill = s as Fill;
	}
	return fill;
}
function compare(
	track: Track,
	signed: number,
	exit: Fill,
	missing: boolean,
): Result | null {
	const { contact, samples, misses } = track;
	const vwap = contact?.vwap;
	let netDelta: number | null = null;
	if (!missing && vwap != null) {
		const notional = Math.abs(signed) * vwap;
		netDelta = signed * (vwap - exit.price) + exit.fee - notional * 0.0006;
		if (!positive(notional) || !Number.isFinite(netDelta)) return null;
	}
	return Object.freeze({
		contact,
		samples,
		misses,
		complete: !missing && track.complete,
		netDelta,
	});
}
function finish(state: State, next: State, p: Position, exit: Fill): State {
	const {
		entryId,
		enteredAt,
		entryPrice,
		entryFee,
		side,
		quantity,
		missingPublication,
	} = p;
	if (exit.clientOrderId === entryId || exit.quantity !== quantity)
		return fail(state, "INVALID_SETTLEMENT");
	const signed = side === "LONG" ? quantity : -quantity;
	const paperNet = signed * (exit.price - entryPrice) - entryFee - exit.fee;
	const fast = compare(p.fast, signed, exit, missingPublication),
		slow = compare(p.slow, signed, exit, missingPublication);
	if (!fast || !slow || !Number.isFinite(paperNet))
		return fail(state, "NUMERIC_RANGE");
	const summary = Object.freeze({
		productId: state.productId,
		entryId,
		enteredAt,
		entryPrice,
		entryFee,
		side,
		quantity,
		missingPublication,
		exitId: exit.clientOrderId,
		exitPrice: exit.price,
		exitFee: exit.fee,
		exitedAt: exit.executedAt,
		paperNet,
		fast,
		slow,
	});
	return Object.freeze({
		...next,
		status: "flat",
		code: "CLOSED",
		position: null,
		summary,
	});
}
// Comparer le contenu de la publication, indépendamment de l'ordre des clés JSON.
function publicationKey(event: Publication) {
	try {
		return JSON.stringify(event, (_, v: unknown) => {
			if (typeof v === "number" && !Number.isFinite(v)) throw new RangeError();
			return v && typeof v === "object" && !Array.isArray(v)
				? Object.fromEntries(
						Object.keys(v)
							.sort()
							.map((k) => [k, Reflect.get(v, k)]),
					)
				: v;
		});
	} catch {
		return null;
	}
}
function publish(state: State, event: Publication): State {
	const { row, close, publishedAt, revision } = event;
	if (row?.productId !== state.productId)
		return fail(state, "IDENTITY_MISMATCH");
	if (
		!Number.isSafeInteger(revision) ||
		revision < 1 ||
		revision > grid.count ||
		revision < state.revision ||
		revision > state.revision + 1 ||
		row.closeAt !== grid.startAt + revision * grid.intervalMs
	)
		return fail(state, "INVALID_REVISION");
	const { closeAt, positionQuantity, averagePrice } = row;
	if (
		!positive(close) ||
		(publishedAt !== null &&
			(!Number.isSafeInteger(publishedAt) ||
				publishedAt < closeAt ||
				publishedAt >= closeAt + grid.intervalMs))
	)
		return fail(state, "INVALID_PUBLICATION");
	const key = publicationKey(event);
	if (!key) return fail(state, "INVALID_PUBLICATION");
	if (revision === state.revision)
		return state.publicationKey === key
			? state
			: fail(state, "INVALID_REVISION");
	const fill = settlement(row);
	if (fill === "INVALID") return fail(state, "INVALID_SETTLEMENT");
	if (fill && publishedAt !== null && fill.executedAt > publishedAt)
		return fail(state, "INVALID_PUBLICATION");
	if (fill && !positive(fill.quantity * fill.price))
		return fail(state, "NUMERIC_RANGE");
	const next = { ...state, revision, publicationKey: key, summary: null };
	let p = state.position;
	if (p) {
		const end: PaperStopObserverEvent = {
			type: "CLOSE",
			productId: state.productId,
			closeAt,
			close,
			baselineStop: false,
		};
		const fast = advance(p.fast, end, state.revision),
			slow = advance(p.slow, end, state.revision);
		if (fast.observer || slow.observer) return fail(state, "INVALID_SEQUENCE");
		p = {
			...p,
			fast,
			slow,
			missingPublication: p.missingPublication || publishedAt === null,
		};
	}
	if (positionQuantity === 0) {
		if (row.protection !== null || averagePrice !== 0)
			return fail(state, "INVALID_POSITION");
		if (p && fill) return finish(state, next, p, fill);
		if (p || fill) return fail(state, "INVALID_SETTLEMENT");
		return Object.freeze({ ...next, code: "FLAT" });
	}
	const side = positionQuantity > 0 ? "LONG" : "SHORT",
		quantity = Math.abs(positionQuantity);
	const protection = normalizePaperPositionProtection(row.protection);
	if (
		!Number.isFinite(positionQuantity) ||
		!protection ||
		protection.side !== side ||
		protection.averagePrice !== averagePrice ||
		protection.enteredAt !== row.lastTradeAt
	)
		return fail(state, "INVALID_POSITION");
	const stop = protection.stopLossPrice;
	if (p) {
		if (
			fill ||
			p.side !== side ||
			p.quantity !== quantity ||
			p.enteredAt !== row.lastTradeAt ||
			p.averagePrice !== averagePrice
		)
			return fail(state, "INVALID_POSITION");
		if (side === "LONG" ? stop < p.stop : stop > p.stop)
			return fail(state, "INVALID_STOP");
	} else {
		if (!fill || fill.quantity !== quantity)
			return fail(state, "INVALID_SETTLEMENT");
		// Même base que paper-execution, sans substituer la moyenne au prix brut.
		const basis =
			(quantity * fill.price + (side === "LONG" ? fill.fee : -fill.fee)) /
			quantity;
		if (!positive(basis)) return fail(state, "NUMERIC_RANGE");
		if (Math.abs(basis - averagePrice) > 8 * Number.EPSILON * basis)
			return fail(state, "INVALID_SETTLEMENT");
		p = {
			entryId: fill.clientOrderId,
			entryPrice: fill.price,
			entryFee: fill.fee,
			enteredAt: fill.executedAt,
			side,
			quantity,
			missingPublication: publishedAt === null,
			averagePrice,
			stop,
			fast: empty,
			slow: empty,
		};
	}
	const fast = start(p.fast, p, event, 5000, stop),
		slow = start(p.slow, p, event, 15000, stop);
	if (fast.observer?.status === "failed" || slow.observer?.status === "failed")
		return fail(state, "INVALID_PUBLICATION");
	return Object.freeze({
		...next,
		status: "open",
		code: "OPEN",
		position: Object.freeze({ ...p, stop, fast, slow }),
	});
}
export function resolvePaperStopBridge(
	state: State,
	event: PaperStopBridgeEvent,
): State {
	if (state.status === "failed" || state.status === "halted")
		return event.type === "RESET"
			? initialPaperStopBridge(state.productId)
			: state;
	if (event.type === "HALT")
		return Object.freeze({
			...state,
			status: "halted",
			code: "HALTED",
			summary: null,
		});
	if (event.type === "RESET") return fail(state, "INVALID_SEQUENCE");
	if (event.runId !== ABC_EXPERIMENT_LOCAL_ID || event.arm !== "C")
		return fail(state, "IDENTITY_MISMATCH");
	if (event.type === "PUBLISH") return publish(state, event);
	if (event.type === "BOOK" || event.type === "MISS")
		return observe(state, event);
	return fail(state, "INVALID_SEQUENCE");
}
