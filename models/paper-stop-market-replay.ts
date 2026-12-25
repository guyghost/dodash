import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import { resolvePaperStopMarket } from "./paper-stop-market.js";
import type {
	StopMarketReplayEvent as Event,
	StopMarketReplayState as State,
} from "./paper-stop-market-replay.types.js";
import {
	initialPaperStopObserver,
	resolvePaperStopObserver,
} from "./paper-stop-observer.js";

const { products, intervalMs } = ABC_CONTINUOUS;
const cadence = 5000,
	slots = 12;
const known = (id: string) => products.some((p) => p === id);
const digest = (hash: string) =>
	typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash);
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
export function initialStopMarketReplay(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		public: false,
		startAt: null,
		closeAt: null,
		lastAt: null,
		publishedAt: null,
		firstSlotAt: null,
		sourceHash: null,
		bookHash: null,
		positions: Object.freeze(
			Object.fromEntries(products.map((id) => [id, null])),
		),
		contacts: Object.freeze({}),
		inFlight: Object.freeze([]),
		received: Object.freeze([]),
		lastBookAt: Object.freeze({}),
		lastSlotAt: Object.freeze({}),
		candles: 0,
		l2: 0,
		valid: 0,
		missed: 0,
		coverage: null,
	});
}
function update(s: State, code: State["code"], patch: Partial<State>): State {
	return Object.freeze({ ...s, ...patch, code });
}
function fail(
	s: State,
	code: Extract<Event, { type: "FAIL" }>["code"] = "INVALID_JOURNAL",
): State {
	return update(s, code, { status: "failed" });
}
// Diagnostics à plat au premier créneau seulement. Aucun saut ni rattrapage implicite.
function nextSlot(s: State, id: string) {
	if (
		s.status !== "observing" ||
		s.firstSlotAt === null ||
		!known(id) ||
		s.contacts[id] ||
		s.inFlight.some((a) => a.productId === id)
	)
		return null;
	const prior = s.lastSlotAt[id];
	if (prior === undefined) return s.firstSlotAt;
	const next = prior + cadence;
	return s.positions[id] &&
		next < s.firstSlotAt + slots * cadence &&
		next < s.closeAt! + intervalMs
		? next
		: null;
}
export function marketReplayDue(
	s: State,
	productId: string,
	slotAt: number,
): boolean {
	return time(slotAt) && nextSlot(s, productId) === slotAt;
}
function reserve(
	s: State,
	e: Extract<Event, { type: "RESERVE" | "MISS" }>,
): State {
	const { productId, slotAt, now } = e;
	if (!known(productId) || !time(slotAt)) return fail(s);
	if (e.type === "RESERVE" && e.kind === "CANDLE") {
		if (
			s.status !== "collecting" ||
			slotAt !== s.closeAt ||
			s.candles >= products.length ||
			s.received.includes(productId) ||
			s.inFlight.some((a) => a.productId === productId)
		)
			return fail(s);
		if (now > slotAt + 120_000) return fail(s, "EXPIRED");
	} else {
		if (
			(e.type === "RESERVE" && e.kind !== "L2") ||
			!marketReplayDue(s, productId, slotAt) ||
			now < slotAt ||
			s.l2 >= products.length * slots
		)
			return fail(s);
		const lastSlotAt = Object.freeze({ ...s.lastSlotAt, [productId]: slotAt });
		if (e.type === "MISS")
			return now > slotAt + 500
				? update(s, "MISSED", { lastSlotAt, missed: s.missed + 1 })
				: fail(s);
		if (now > slotAt + 500) return fail(s, "EXPIRED");
		s = { ...s, lastSlotAt };
	}
	const attempt = Object.freeze({
		productId,
		slotAt,
		kind: e.kind,
		sentAt: now,
	});
	return update(s, "RESERVED", {
		inFlight: Object.freeze([...s.inFlight, attempt]),
		candles: s.candles + Number(e.kind === "CANDLE"),
		l2: s.l2 + Number(e.kind === "L2"),
	});
}
function result(s: State, e: Extract<Event, { type: "RESULT" }>): State {
	const { productId, kind, slotAt } = e;
	const pending = s.inFlight.find(
		(a) => a.kind === kind && a.productId === productId && a.slotAt === slotAt,
	);
	if (!pending || typeof e.ok !== "boolean") return fail(s);
	const inFlight = Object.freeze(s.inFlight.filter((a) => a !== pending));
	if (
		(kind === "CANDLE" || !e.ok) &&
		("raw" in e || "sentAt" in e || "receivedAt" in e)
	)
		return fail(s);
	if (kind === "CANDLE") {
		if (!e.ok) return fail({ ...s, inFlight }, "INVALID_SOURCE");
		return update(s, "RECEIVED", {
			inFlight,
			received: Object.freeze([...s.received, productId]),
		});
	}
	const miss = () => update(s, "MISSED", { inFlight, missed: s.missed + 1 });
	if (!e.ok) return miss();
	const { sentAt, receivedAt, raw } = e;
	if (
		!time(sentAt) ||
		!time(receivedAt) ||
		sentAt < pending.sentAt ||
		receivedAt < sentAt ||
		receivedAt > e.now ||
		!Object.hasOwn(e, "raw")
	)
		return fail(s);
	const market = resolvePaperStopMarket({
		coin: productId.slice(0, -4),
		slotAt,
		sentAt,
		receivedAt,
		previousBookAt: s.lastBookAt[productId] ?? null,
		quantity: null,
		raw,
	});
	if (!market.ok || market.bookAt < s.publishedAt!) return miss();
	const { bookAt, book } = market;
	let contacts = s.contacts;
	const p = s.positions[productId];
	if (p) {
		// Le diagnostic ne produit aucun prix de sortie ; seul l'observateur dimensionne un contact.
		const watcher = resolvePaperStopObserver(initialPaperStopObserver(), {
			type: "START",
			position: { ...p, productId, publishedAt: s.publishedAt! },
			start: s.closeAt!,
			cadenceMs: cadence,
		});
		const observed = resolvePaperStopObserver(watcher, {
			type: "SAMPLE",
			productId,
			requestAt: slotAt,
			bookAt,
			receivedAt,
			book,
		});
		if (observed.status === "failed" || observed.code === "MISSED")
			return miss();
		if (observed.contact)
			contacts = Object.freeze({
				...contacts,
				[productId]: Object.freeze({
					slotAt,
					receivedAt,
					bookAt,
					vwap: observed.contact.vwap,
				}),
			});
	}
	return update(s, "BOOK", {
		inFlight,
		contacts,
		valid: s.valid + 1,
		lastBookAt: Object.freeze({ ...s.lastBookAt, [productId]: bookAt }),
	});
}
function publish(s: State, e: Extract<Event, { type: "PUBLISHED" }>): State {
	const { positions, now, hash, checkpointHash, traceHash } = e;
	if (
		!digest(hash) ||
		!digest(checkpointHash) ||
		!digest(traceHash) ||
		!positions ||
		typeof positions !== "object" ||
		Array.isArray(positions) ||
		Object.keys(positions).length !== products.length
	)
		return fail(s, "INVALID_STEP");
	const saved: Record<string, State["positions"][string]> = {};
	for (const id of products) {
		const p = positions[id];
		if (!Object.hasOwn(positions, id) || p === undefined)
			return fail(s, "INVALID_STEP");
		if (p === null) {
			saved[id] = null;
			continue;
		}
		if (
			!p ||
			typeof p !== "object" ||
			Object.keys(p).length !== 4 ||
			!time(p.enteredAt) ||
			p.enteredAt < s.closeAt! - 11 * intervalMs ||
			p.enteredAt > s.closeAt! + 1 ||
			p.enteredAt % intervalMs > 1 ||
			(p.side !== "LONG" && p.side !== "SHORT") ||
			!Number.isFinite(p.stop) ||
			p.stop <= 0 ||
			!Number.isFinite(p.quantity) ||
			p.quantity <= 0
		)
			return fail(s, "INVALID_STEP");
		saved[id] = Object.freeze({
			side: p.side,
			quantity: p.quantity,
			stop: p.stop,
			enteredAt: p.enteredAt,
		});
	}
	return update(s, "PUBLISHED", {
		status: "observing",
		positions: Object.freeze(saved),
		bookHash: hash,
		publishedAt: now,
		firstSlotAt: Math.ceil((now + 1000) / cadence) * cadence,
	});
}
export function resolveStopMarketReplay(state: State, event: Event): State {
	if (
		state.status === "ended" ||
		state.status === "failed" ||
		state.status === "halted"
	)
		return state;
	const { now, type } = event;
	if (!time(now) || now < (state.lastAt ?? 0)) return fail(state);
	const s = { ...state, lastAt: now };
	if ("public" in event && (type !== "START" || event.public !== true))
		return fail(s);
	if (type === "STOP" || type === "RATE_LIMIT" || type === "RECOVER")
		return update(s, type === "RECOVER" ? "LOST" : type, { status: "halted" });
	if (type === "FAIL")
		return fail(
			s,
			[
				"INVALID_SOURCE",
				"INVALID_STEP",
				"EXPIRED",
				"INVALID_JOURNAL",
				"MISMATCH",
			].includes(event.code)
				? event.code
				: "INVALID_JOURNAL",
		);
	if (type === "START" && s.status === "idle") {
		const closeAt = Math.floor(now / intervalMs) * intervalMs;
		if (
			closeAt < Date.UTC(2026, 11, 25) ||
			closeAt >= Date.UTC(2026, 11, 27) ||
			now - closeAt < 60_000 ||
			now - closeAt > 120_000
		)
			return fail(s, "EXPIRED");
		return update(s, "STARTED", {
			status: "collecting",
			public: event.public === true,
			startAt: now,
			closeAt,
		});
	}
	if (s.status === "idle") return fail(s);
	if (
		((s.status === "collecting" || s.status === "computing") &&
			now > s.startAt! + 45_000) ||
		s.inFlight.some((a) => a.kind === "CANDLE" && now > a.sentAt + 30_000)
	)
		return fail(s, "EXPIRED");
	switch (event.type) {
		case "RESERVE":
		case "MISS":
			return reserve(s, event);
		case "RESULT":
			return result(s, event);
		case "GRID_VERIFIED":
			if (
				s.status !== "collecting" ||
				s.inFlight.length ||
				s.received.length !== products.length ||
				!digest(event.hash)
			)
				return fail(s, "INVALID_SOURCE");
			return update(s, "GRID_VERIFIED", {
				status: "computing",
				sourceHash: event.hash,
			});
		case "PUBLISHED":
			return s.status === "computing" ? publish(s, event) : fail(s);
		case "OBSERVATION_ENDED":
			if (
				s.status !== "observing" ||
				s.inFlight.length ||
				products.some((id) => nextSlot(s, id) !== null)
			)
				return fail(s);
			return update(s, "OBSERVATION_ENDED", {
				status: "replaying",
				coverage: s.missed ? "PARTIAL" : "COMPLETE",
			});
		case "REPLAY_VERIFIED":
			if (s.status !== "replaying") return fail(s);
			return event.resumedHash === s.bookHash && event.fullHash === s.bookHash
				? update(s, "MATCH", { status: "ended" })
				: fail(s, "MISMATCH");
		default:
			return fail(s);
	}
}
