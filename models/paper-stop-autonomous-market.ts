import type {
	AutonomousAttempt as Attempt,
	PaperStopAutonomousEvent as Event,
	AutonomousProtection as Protection,
	PaperStopAutonomousState as State,
} from "./paper-stop-autonomous.types.js";
import {
	dayMs,
	autonomousHash as digest,
	autonomousPolicy as policy,
	autonomousTime as time,
} from "./paper-stop-autonomous-admission.js";
import {
	candleAt,
	fail,
	finished,
	halt,
	positive,
	update,
} from "./paper-stop-autonomous-schedule.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

const {
	products,
	observers: { FAST_5: fast, FAST_15: slow },
} = grid;
type Act<T extends Event["type"]> = Extract<Event, { type: T }>;
export function reserve(s: State, e: Act<"RESERVE" | "RESERVE_L2">) {
	const candles = e.type === "RESERVE",
		slotAt = candles ? candleAt(s) : s.nextAt,
		revision = s.revision + Number(candles);
	if (slotAt === null || e.now < slotAt || e.now > slotAt + policy.sendMs)
		return fail(s, "INVALID_TIME");
	if (
		candles
			? e.revision !== revision || finished(s)
			: e.slotAt !== slotAt || (s.status === "ready" && slotAt === e.now)
	)
		return fail(s);
	const family = candles ? "CANDLE" : "L2";
	if (
		s.inFlight.some(
			(a) =>
				a.family === family || (a.slotAt === slotAt && a.reservedAt !== e.now),
		)
	)
		return fail(s);
	const batch = products
		.filter((id) => candles || s.positions[id]?.nextAt === slotAt)
		.map((productId) =>
			Object.freeze({
				family,
				productId,
				slotAt,
				generation: s.generation,
				revision,
				parentHash: s.bookHash,
				reservedAt: e.now,
			} as const),
		);
	if (!batch.length) return fail(s);
	const inFlight = Object.freeze([...s.inFlight, ...batch]),
		summary = { ...s.summary },
		bookDay = Math.floor(slotAt / dayMs);
	if (candles) {
		summary.candles += batch.length;
		summary.rows += batch.length * (revision === 1 ? grid.warmup + 1 : 2);
		if (
			summary.candles > s.segment * grid.maxCandlePosts ||
			summary.rows >
				grid.maxCandleRows + (s.segment - 1) * grid.maxCandlePosts * 2
		)
			return halt(s, "BUDGET");
		return update(s, "RESERVED", {
			inFlight,
			status: "collecting",
			summary: Object.freeze(summary),
		});
	}
	const dailyBooks = (bookDay === s.bookDay ? s.dailyBooks : 0) + batch.length;
	if (dailyBooks > grid.maxL2Reads) return halt(s, "BUDGET");
	summary.books += batch.length;
	if (slotAt % slow === 0) summary.shared += batch.length;
	return update(s, "RESERVED_L2", {
		inFlight,
		summary: Object.freeze(summary),
		dailyBooks,
		bookDay,
	});
}
export function attempt(s: State, e: Act<"BOOK" | "MISS" | "RESULT">) {
	return s.inFlight.find(
		(a) =>
			a.productId === e.productId &&
			a.revision === e.revision &&
			(e.type === "RESULT"
				? a.family === "CANDLE"
				: a.family === "L2" &&
					e.family === a.family &&
					a.slotAt === e.slotAt &&
					a.generation === e.generation &&
					a.parentHash === e.parentHash &&
					a.reservedAt === e.reservedAt),
	);
}
export function receive(
	s: State,
	e: Act<"BOOK" | "MISS" | "RESULT">,
	a: Attempt | undefined,
) {
	if (!a) return fail(s);
	if (e.type === "MISS") return halt(s);
	if ((a.family === "CANDLE" ? s.nextAt : candleAt(s)) === a.slotAt)
		return fail(s);
	const { sentAt, receivedAt } = e;
	if (
		!time(sentAt) ||
		!time(receivedAt) ||
		sentAt < a.reservedAt ||
		receivedAt < sentAt ||
		receivedAt > e.now
	)
		return fail(s, "INVALID_TIME");
	if (sentAt > a.slotAt + policy.sendMs) return halt(s);
	const inFlight = Object.freeze(s.inFlight.filter((p) => p !== a));
	if (e.type === "RESULT")
		return e.ok === true && receivedAt <= sentAt + policy.candleMs
			? update(s, "RESULT", { inFlight })
			: halt(s);
	const { bookAt, bid, productId: id, fillHash, bookHash } = e,
		p = s.positions[id];
	if (
		!p ||
		p.nextAt !== a.slotAt ||
		receivedAt > a.slotAt + policy.bookMs ||
		!time(bookAt) ||
		bookAt > receivedAt ||
		receivedAt - bookAt > policy.bookMs ||
		bookAt < p.publishedAt ||
		(p.lastBookAt !== null && bookAt <= p.lastBookAt) ||
		!positive(bid)
	)
		return halt(s);
	if (bid > p.stop) {
		if (fillHash !== null || bookHash !== undefined)
			return fail(s, "INVALID_SETTLEMENT");
		const renewed = Object.freeze({
			...p,
			lastBookAt: bookAt,
			nextAt: p.nextAt + fast,
		});
		return update(s, "BOOK", {
			inFlight,
			positions: Object.freeze({ ...s.positions, [id]: renewed }),
		});
	}
	if (fillHash === null) return halt(s, "INSUFFICIENT_DEPTH");
	if (
		!digest(fillHash) ||
		!bookHash ||
		!digest(bookHash) ||
		bookHash === s.bookHash ||
		bookHash === fillHash
	)
		return fail(s, "INVALID_SETTLEMENT");
	// Les autres lectures du lot restent liées à leur réservation, même après la première vente.
	const late =
		receivedAt >= s.closeAt
			? Object.freeze({
					parentHash: s.late?.parentHash ?? s.bookHash,
					generation: s.late?.generation ?? s.generation,
					products: Object.freeze([...(s.late?.products ?? []), id]),
				})
			: null;
	return update(s, "SOLD", {
		late,
		bookHash,
		inFlight,
		generation: s.generation + 1,
		positions: Object.freeze({ ...s.positions, [id]: null }),
		summary: Object.freeze({ ...s.summary, sales: s.summary.sales + 1 }),
	});
}
export function publish(s: State, e: Act<"PUBLISH">, previousAt: number) {
	if (
		s.status !== "ready" ||
		s.inFlight.length ||
		!digest(e.hash) ||
		e.hash === s.bookHash ||
		!e.positions ||
		Object.keys(e.positions).length !== products.length
	)
		return fail(s, "INVALID_STEP");
	if (!time(e.decidedAt) || e.decidedAt < previousAt || e.decidedAt > e.now)
		return fail(s, "INVALID_TIME");
	if ((s.late !== null) !== e.merged) return halt(s, "CONFLICT");
	if (
		s.nextAt !== null &&
		(s.nextAt < e.decidedAt || (s.nextAt > e.decidedAt && s.nextAt <= e.now))
	)
		return halt(s);
	const positions: Record<string, Protection | null> = {};
	for (const id of products) {
		const p = e.positions[id],
			old = s.positions[id];
		if (s.late && Boolean(p) !== Boolean(old)) return halt(s, "CONFLICT");
		if (p === null) {
			positions[id] = null;
			continue;
		}
		if (
			p?.side !== "LONG" ||
			!time(p.enteredAt) ||
			p.enteredAt < s.startAt ||
			p.enteredAt > s.closeAt + 1 ||
			!positive(p.quantity) ||
			!positive(p.stop) ||
			(!old && p.enteredAt < s.closeAt - grid.intervalMs) ||
			(old &&
				(p.enteredAt !== old.enteredAt ||
					p.stop < old.stop ||
					p.quantity !== old.quantity))
		)
			return halt(s, "UNSUPPORTED_BOOK");
		const nextAt = old?.nextAt ?? Math.ceil((e.now + 1000) / fast) * fast;
		positions[id] = Object.freeze({
			side: "LONG",
			enteredAt: p.enteredAt,
			quantity: p.quantity,
			stop: p.stop,
			publishedAt: e.now,
			nextAt,
			lastBookAt: old?.lastBookAt ?? null,
		});
	}
	const { summary: t } = s;
	return update(s, "PUBLISHED", {
		status: "watching",
		generation: s.generation + 1,
		revision: s.revision + 1,
		closeAt: s.closeAt + grid.intervalMs,
		publishedAt: e.now,
		bookHash: e.hash,
		positions: Object.freeze(positions),
		token: null,
		computingAt: null,
		candidateHash: null,
		deliveredAt: null,
		late: null,
		summary: Object.freeze({
			...t,
			publications: t.publications + 1,
			decisions: t.decisions + products.length,
			rejected: t.rejected + Number(e.merged),
		}),
	});
}
