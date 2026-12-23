import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import type {
	PaperStopCollectorEvent as Event,
	PaperStopCollectorState as State,
} from "./paper-stop-collector.types.js";

const { products, intervalMs } = ABC_CONTINUOUS;
const day = Date.UTC(2026, 11, 23),
	midnight = day + 86400000;
const known = (id: string) => products.some((p) => p === id);
const positive = (n: number) => Number.isFinite(n) && n > 0;
const emptyContact = Object.freeze({ fast: null, slow: null });
function byProduct<T>(value: T): Readonly<Record<string, T>> {
	return Object.freeze(Object.fromEntries(products.map((id) => [id, value])));
}
export function initialPaperStopCollector(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		public: false,
		startAt: null,
		startedAt: null,
		lastAt: null,
		publishedAt: null,
		fingerprint: null,
		revision: 0,
		positions: byProduct(null),
		contacts: byProduct(emptyContact),
		lastBookAt: Object.freeze({}),
		lastSlotAt: Object.freeze({}),
		received: Object.freeze([]),
		inFlight: Object.freeze([]),
		totals: Object.freeze({
			candles: 0,
			reads: 0,
			shared: 0,
			missed: 0,
			books: 0,
			discarded: 0,
		}),
	});
}
function fail(s: State, code: State["code"] = "INVALID_SEQUENCE"): State {
	return Object.freeze({ ...s, status: "failed", code });
}
function update(
	s: State,
	code: State["code"],
	patch: Partial<State> = {},
): State {
	return Object.freeze({ ...s, ...patch, code });
}
function counts(s: State, field: keyof State["totals"], shared = false) {
	const t = s.totals;
	return Object.freeze({
		...t,
		[field]: t[field] + 1,
		shared: t.shared + Number(shared),
	});
}
export function collectorDue(s: State, id: string, slotAt: number): boolean {
	if (
		s.status !== "running" ||
		!s.revision ||
		!known(id) ||
		!s.positions[id] ||
		!Number.isSafeInteger(slotAt) ||
		slotAt % 5000 !== 0 ||
		slotAt < s.startAt! + 350000 ||
		slotAt > s.startAt! + 405000 ||
		slotAt + 500 < s.publishedAt! ||
		slotAt <= (s.lastSlotAt[id] ?? 0) ||
		s.inFlight.some((a) => a.kind === "L2" && a.productId === id)
	)
		return false;
	const c = s.contacts[id]!;
	return c.fast === null || (slotAt % 15000 === 0 && c.slow === null);
}
function publish(s: State, e: Extract<Event, { type: "PUBLISH" }>): State {
	const { revision, positions, fingerprint, now } = e;
	if (
		revision !== (s.revision === 0 ? 12 : 13) ||
		s.revision === 13 ||
		s.received.length !== products.length
	)
		return fail(s);
	if (
		typeof fingerprint !== "string" ||
		!/^[a-f0-9]{64}$/i.test(fingerprint) ||
		!positions ||
		typeof positions !== "object" ||
		Array.isArray(positions) ||
		Object.keys(positions).length !== products.length
	)
		return fail(s, "INVALID_PUBLICATION");
	const next: Record<string, State["positions"][string]> = {},
		contacts: Record<string, State["contacts"][string]> = {};
	for (const id of products) {
		const p = positions[id],
			old = s.positions[id];
		contacts[id] = emptyContact;
		if (!Object.hasOwn(positions, id) || p === undefined)
			return fail(s, "INVALID_PUBLICATION");
		if (p === null) {
			next[id] = null;
			continue;
		}
		if (
			!p ||
			!positive(p.stop) ||
			!positive(p.quantity) ||
			!Number.isSafeInteger(p.enteredAt) ||
			(p.side !== "LONG" && p.side !== "SHORT") ||
			p.enteredAt % intervalMs > 1
		)
			return fail(s, "INVALID_PUBLICATION");
		if (old && p.enteredAt === old.enteredAt) {
			if (
				p.side !== old.side ||
				p.quantity !== old.quantity ||
				(p.side === "LONG" ? p.stop < old.stop : p.stop > old.stop)
			)
				return fail(s, "INVALID_PUBLICATION");
			contacts[id] = s.contacts[id]!;
		} else {
			const close = s.startAt! + (revision === 13 ? intervalMs : 0);
			if (
				p.enteredAt > close + 1 ||
				p.enteredAt < close - (revision === 12 ? 11 * intervalMs : 0)
			)
				return fail(s, "INVALID_PUBLICATION");
		}
		next[id] = Object.freeze({
			side: p.side,
			quantity: p.quantity,
			enteredAt: p.enteredAt,
			stop: p.stop,
		});
	}
	return update(s, "PUBLISHED", {
		positions: Object.freeze(next),
		contacts: Object.freeze(contacts),
		revision,
		publishedAt: now,
		fingerprint,
		received: Object.freeze([]),
	});
}
function candle(
	s: State,
	e: Extract<Event, { type: "RESERVE_CANDLE" | "RESULT_CANDLE" }>,
): State {
	const { revision, productId, now } = e;
	if (
		!known(productId) ||
		s.revision === 13 ||
		revision !== (s.revision === 0 ? 12 : 13) ||
		s.received.includes(productId)
	)
		return fail(s);
	const pending = s.inFlight.find(
		(a) => a.kind === "CANDLE" && a.productId === productId,
	);
	if (e.type === "RESULT_CANDLE")
		return pending
			? update(s, "RECEIVED", {
					inFlight: Object.freeze(s.inFlight.filter((a) => a !== pending)),
					received: Object.freeze([...s.received, productId]),
				})
			: fail(s);
	if (pending) return fail(s);
	const slotAt = revision === 12 ? s.startedAt! : s.startAt! + 360000;
	if (
		now < slotAt ||
		now > (revision === 12 ? s.startAt! + 120000 : slotAt + 500)
	)
		return fail(s, "OUTSIDE_WINDOW");
	const attempt = Object.freeze({
		kind: "CANDLE",
		productId,
		revision,
		slotAt,
		sentAt: now,
	} as const);
	return update(s, "RESERVED", {
		inFlight: Object.freeze([...s.inFlight, attempt]),
		totals: counts(s, "candles"),
	});
}
function settle(s: State, e: Extract<Event, { slotAt: number }>): State {
	const { productId: id, revision, slotAt, now } = e;
	const pending = s.inFlight.find(
		(a) =>
			a.kind === "L2" &&
			a.productId === id &&
			a.slotAt === slotAt &&
			a.revision === revision,
	);
	if (!pending) return fail(s);
	const inFlight = Object.freeze(s.inFlight.filter((a) => a !== pending));
	if (
		e.type !== "BOOK" ||
		revision !== s.revision ||
		now > slotAt + 2000 ||
		!Number.isSafeInteger(e.bookAt) ||
		e.bookAt < s.publishedAt! ||
		e.bookAt > now ||
		now - e.bookAt > 2000 ||
		e.bookAt <= (s.lastBookAt[id] ?? 0) ||
		!positive(e.bid) ||
		!positive(e.ask) ||
		e.bid >= e.ask
	)
		return update(s, "DISCARDED", { inFlight, totals: counts(s, "discarded") });
	const p = s.positions[id]!,
		c = s.contacts[id]!;
	const hit = p.side === "LONG" ? e.bid <= p.stop : e.ask >= p.stop;
	const contact = Object.freeze({
		fast: c.fast ?? slotAt,
		slow: slotAt % 15000 === 0 ? (c.slow ?? slotAt) : c.slow,
	});
	return update(s, "BOOK", {
		inFlight,
		lastBookAt: Object.freeze({ ...s.lastBookAt, [id]: e.bookAt }),
		contacts: hit
			? Object.freeze({ ...s.contacts, [id]: contact })
			: s.contacts,
		totals: counts(s, "books"),
	});
}
export function resolvePaperStopCollector(state: State, event: Event): State {
	if (state.status !== "idle" && state.status !== "running") return state;
	const { now, type } = event;
	if (!Number.isSafeInteger(now) || now < (state.lastAt ?? 0))
		return fail(state, "INVALID_TIME");
	const s = { ...state, lastAt: now };
	if ("public" in event && (event.type !== "START" || event.public !== true))
		return fail(s);
	if (type === "STOP" || type === "RATE_LIMIT")
		return update(s, type, { status: "halted" });
	if (type === "START" && s.status === "idle") {
		const startAt = Math.floor(now / intervalMs) * intervalMs;
		if (
			startAt < day ||
			startAt + 410000 >= midnight ||
			now - startAt < 60000 ||
			now - startAt > 120000
		)
			return fail(s, "OUTSIDE_WINDOW");
		return update(s, "STARTED", {
			status: "running",
			startAt,
			startedAt: now,
			public: event.public === true,
		});
	}
	if (s.status !== "running") return fail(s);
	if (type === "RECOVER" && (s.public || s.inFlight.length))
		return update(s, "LOST", { status: "halted" });
	const end = s.startAt! + 410000;
	if (
		(!s.revision && now > s.startedAt! + 45000) ||
		(s.revision !== 13 && now >= end) ||
		s.inFlight.some((a) => a.kind === "CANDLE" && now > a.sentAt + 30000)
	)
		return fail(s, "EXPIRED");
	switch (event.type) {
		case "RECOVER":
			return update(s, "RECOVERED");
		case "END":
			return now >= end && s.revision === 13 && !s.inFlight.length
				? update(s, "ENDED", { status: "ended" })
				: fail(s);
		case "PUBLISH":
			return publish(s, event);
		case "RESERVE_CANDLE":
		case "RESULT_CANDLE":
			return candle(s, event);
		case "BOOK":
		case "UNAVAILABLE":
			return settle(s, event);
		case "RESERVE_L2":
		case "MISS": {
			const { productId, revision, slotAt } = event;
			if (revision !== s.revision || !collectorDue(s, productId, slotAt))
				return fail(s);
			if (now < slotAt || (type === "MISS") !== now > slotAt + 500)
				return fail(s, "OUTSIDE_WINDOW");
			const lastSlotAt = Object.freeze({
				...s.lastSlotAt,
				[productId]: slotAt,
			});
			if (type === "MISS")
				return update(s, "MISSED", { lastSlotAt, totals: counts(s, "missed") });
			const attempt = Object.freeze({
				kind: "L2",
				productId,
				revision,
				slotAt,
				sentAt: now,
			} as const);
			const shared =
				slotAt % 15000 === 0 && s.contacts[productId]!.fast === null;
			return update(s, "RESERVED", {
				lastSlotAt,
				inFlight: Object.freeze([...s.inFlight, attempt]),
				totals: counts(s, "reads", shared),
			});
		}
		default:
			return fail(s);
	}
}
