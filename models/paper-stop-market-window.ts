import { ABC_PROTOCOL } from "./paper-abc-holdout.js";
import { depthExits, verifyDepthFills } from "./paper-stop-depth-accounting.js";
import { resolvePaperStopMarket } from "./paper-stop-market.js";
import { readWindowPockets } from "./paper-stop-market-window.book.js";
import type {
	StopMarketWindowEvent as Event,
	StopMarketWindowState as State,
} from "./paper-stop-market-window.types.js";
import { resolvePaperStopObserver } from "./paper-stop-observer.js";

const { products, intervalMs } = ABC_PROTOCOL;
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
const digest = (v: string) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const empty = Object.freeze([]);
export function initialStopMarketWindow(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		public: false,
		startAt: null,
		lastAt: null,
		closeAt: null,
		publishedAt: null,
		firstSlotAt: null,
		sourceHash: null,
		bookHash: null,
		settledHash: null,
		nextSourceHash: null,
		advancedHash: null,
		inFlight: empty,
		received: empty,
		candles: 0,
		l2: 0,
		valid: 0,
		missed: 0,
		pockets: Object.freeze({}),
		observers: Object.freeze({}),
		exits: empty,
		fills: empty,
	});
}
function update(s: State, code: State["code"], patch: Partial<State>): State {
	return Object.freeze({ ...s, ...patch, code });
}
function fail(
	s: State,
	code: Extract<Event, { type: "FAIL" }>["code"] = "INVALID_JOURNAL",
) {
	return update(s, code, { status: "failed" });
}
function candle(s: State, e: Extract<Event, { type: "RESERVE" | "RESULT" }>) {
	const { productId, revision, now } = e;
	if (
		!products.includes(productId) ||
		!(
			(revision === 12 && s.status === "collecting") ||
			(revision === 13 && s.status === "waiting")
		) ||
		s.received.includes(productId)
	)
		return fail(s);
	const pending = s.inFlight.find((a) => a.productId === productId);
	if (e.type === "RESERVE") {
		if (pending || s.candles >= (revision === 12 ? 4 : 8)) return fail(s);
		const slotAt = s.closeAt! + (revision === 12 ? 60000 : 360000);
		if (now < slotAt || now > slotAt + (revision === 12 ? 60000 : 500))
			return fail(s, "EXPIRED");
		const a = Object.freeze({
			kind: "CANDLE" as const,
			revision,
			productId,
			slotAt,
			reservedAt: now,
		});
		return update(s, "RESERVED", {
			inFlight: Object.freeze([...s.inFlight, a]),
			candles: s.candles + 1,
		});
	}
	if (pending?.kind !== "CANDLE" || pending.revision !== revision)
		return fail(s);
	const next = {
		...s,
		inFlight: Object.freeze(s.inFlight.filter((a) => a !== pending)),
	};
	return e.ok === true
		? update(next, "RECEIVED", {
				received: Object.freeze([...s.received, productId]),
			})
		: fail(next, "INVALID_SOURCE");
}
export function marketWindowDue(
	s: State,
	productId: string,
	slotAt: number,
): boolean {
	return (
		s.status === "observing" &&
		time(slotAt) &&
		s.observers[productId]?.nextAt === slotAt &&
		!s.inFlight.some((a) => a.productId === productId)
	);
}
function observe(
	s: State,
	e: Extract<Event, { type: "RESERVE_L2" | "BOOK" | "MISS" }>,
) {
	const { productId, slotAt, now } = e,
		o = s.observers[productId];
	if (
		s.status !== "observing" ||
		o?.status !== "watching" ||
		!time(slotAt) ||
		o.nextAt !== slotAt ||
		now < slotAt
	)
		return fail(s);
	const pending = s.inFlight.find((a) => a.productId === productId);
	if (e.type === "RESERVE_L2") {
		if (pending || s.l2 >= 188) return fail(s);
		if (now > slotAt + 500) return fail(s, "EXPIRED");
		const a = Object.freeze({
			kind: "L2" as const,
			revision: 12 as const,
			productId,
			slotAt,
			reservedAt: now,
		});
		return update(s, "RESERVED", {
			inFlight: Object.freeze([...s.inFlight, a]),
			l2: s.l2 + 1,
		});
	}
	if (!pending && (e.type !== "MISS" || now <= slotAt + 500)) return fail(s);
	const miss = () =>
		resolvePaperStopObserver(o, { type: "MISS", productId, requestAt: slotAt });
	let next: ReturnType<typeof resolvePaperStopObserver>;
	if (e.type === "MISS") next = miss();
	else {
		if (
			!time(e.sentAt) ||
			!time(e.receivedAt) ||
			e.sentAt < pending!.reservedAt ||
			e.receivedAt < e.sentAt ||
			e.receivedAt > now
		)
			return fail(s);
		const m = resolvePaperStopMarket({
			coin: productId.slice(0, -4),
			slotAt,
			sentAt: e.sentAt,
			receivedAt: e.receivedAt,
			previousBookAt: o.lastBookAt,
			raw: e.raw,
			quantity: null,
		});
		next =
			m.ok && m.bookAt >= s.publishedAt!
				? resolvePaperStopObserver(o, {
						type: "SAMPLE",
						productId,
						requestAt: slotAt,
						book: m.book,
						bookAt: m.bookAt,
						receivedAt: e.receivedAt,
					})
				: miss();
	}
	if (next.status === "failed") return fail(s, "INVALID_BOOK");
	const lost = next.misses > o.misses;
	return update(s, lost ? "MISSED" : "BOOK", {
		observers: Object.freeze({ ...s.observers, [productId]: next }),
		inFlight: Object.freeze(s.inFlight.filter((a) => a !== pending)),
		valid: s.valid + Number(!lost),
		missed: s.missed + Number(lost),
	});
}
export function resolveStopMarketWindow(state: State, event: Event): State {
	const { type, now } = event;
	if (["ended", "failed", "halted"].includes(state.status))
		return type === "RESET" && time(now) && now >= (state.lastAt ?? 0)
			? initialStopMarketWindow()
			: state;
	if (!time(now) || now < (state.lastAt ?? 0)) return fail(state);
	const s = { ...state, lastAt: now };
	if ("public" in event && (type !== "START" || event.public !== true))
		return fail(s);
	if (type === "STOP" || type === "RATE_LIMIT" || type === "RECOVER")
		return update(s, type === "RECOVER" ? "UNCERTAIN" : type, {
			status: "halted",
		});
	if (type === "FAIL")
		return fail(
			s,
			[
				"INVALID_SOURCE",
				"INVALID_BOOK",
				"INVALID_STEP",
				"INVALID_SETTLEMENT",
				"INVALID_JOURNAL",
				"EXPIRED",
				"MISMATCH",
			].includes(event.code)
				? event.code
				: "INVALID_JOURNAL",
		);
	if (s.status === "idle") {
		if (type !== "START") return fail(s);
		const closeAt = Math.floor(now / intervalMs) * intervalMs;
		if (
			now - closeAt < 60000 ||
			now - closeAt > 120000 ||
			!time(closeAt + 410000) ||
			Math.floor(closeAt / 86400000) !==
				Math.floor((closeAt + 410000) / 86400000) ||
			(event.public &&
				(closeAt < Date.UTC(2026, 11, 26) || closeAt >= Date.UTC(2026, 11, 27)))
		)
			return fail(s, "EXPIRED");
		return update(s, "STARTED", {
			status: "collecting",
			public: event.public === true,
			closeAt,
			startAt: now,
		});
	}
	if (
		(s.status !== "verifying" && now >= s.closeAt! + 410000) ||
		(["collecting", "computing"].includes(s.status) &&
			now > s.startAt! + 45000) ||
		s.inFlight.some((a) => a.kind === "CANDLE" && now > a.reservedAt + 30000)
	)
		return fail(s, "EXPIRED");
	switch (type) {
		case "RESERVE":
		case "RESULT":
			return candle(s, event);
		case "GRID_VERIFIED":
		case "NEXT_GRID_VERIFIED": {
			const first = type === "GRID_VERIFIED";
			if (
				s.status !== (first ? "collecting" : "waiting") ||
				s.inFlight.length ||
				s.received.length !== 4 ||
				!digest(event.hash)
			)
				return fail(s, "INVALID_SOURCE");
			return update(
				s,
				type,
				first
					? { status: "computing", sourceHash: event.hash, received: empty }
					: {
							status: "advancing",
							nextSourceHash: event.hash,
							received: empty,
						},
			);
		}
		case "PUBLISHED": {
			if (s.status !== "computing") return fail(s);
			if (![event.hash, event.checkpointHash, event.traceHash].every(digest))
				return fail(s, "INVALID_STEP");
			const result = readWindowPockets(event.book, s.closeAt!, now);
			if (!result) return fail(s, "INVALID_BOOK");
			const { unsupported, ...publication } = result;
			return update(s, unsupported ? "UNSUPPORTED_POSITION" : "PUBLISHED", {
				...publication,
				bookHash: event.hash,
				publishedAt: now,
				status: unsupported ? "halted" : "observing",
			});
		}
		case "RESERVE_L2":
		case "BOOK":
		case "MISS":
			return observe(s, event);
		case "SEAL":
			if (
				s.status !== "observing" ||
				s.inFlight.length ||
				Object.values(s.observers).some((o) => o.nextAt !== null)
			)
				return fail(s);
			return update(s, "SEALED", { status: "pricing", exits: depthExits(s) });
		case "SETTLED": {
			if (s.status !== "pricing") return fail(s);
			const result = verifyDepthFills(s, event.fills);
			if (!result || !digest(event.hash)) return fail(s, "INVALID_SETTLEMENT");
			const ok = result.code === "READY";
			return update(s, ok ? "SETTLED" : result.code, {
				status: ok ? "waiting" : "halted",
				settledHash: event.hash,
				pockets: result.pockets,
				fills: result.fills,
			});
		}
		case "ADVANCED":
			if (s.status !== "advancing" || !digest(event.hash))
				return fail(s, "INVALID_STEP");
			return update(s, "ADVANCED", {
				status: "verifying",
				advancedHash: event.hash,
			});
		case "VERIFIED":
			if (s.status !== "verifying") return fail(s);
			return event.hash === s.advancedHash
				? update(s, "MATCH", { status: "ended" })
				: fail(s, "MISMATCH");
		default:
			return fail(s);
	}
}
