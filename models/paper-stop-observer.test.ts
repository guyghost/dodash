import { describe, expect, it } from "vitest";
import {
	initialPaperStopObserver as idle,
	type PaperStopObserverPosition,
	resolvePaperStopObserver as step,
} from "./paper-stop-observer.js";

const start = 300_000,
	productId = "BTC-USD";
const position: PaperStopObserverPosition = {
	productId,
	side: "LONG",
	quantity: 3,
	stop: 100,
	enteredAt: 0,
	publishedAt: start,
};
const begin = { type: "START", start, cadenceMs: 5000, position } as const;
const close = {
	type: "CLOSE",
	productId,
	closeAt: 600_000,
	close: 98,
	baselineStop: true,
} as const;
const level = (price: number, quantity = 1) => ({ price, quantity });
function sample(short = false) {
	return {
		type: "SAMPLE" as const,
		productId,
		requestAt: start,
		bookAt: start + 20,
		receivedAt: start + 80,
		book: {
			bids: short ? [level(99, 10)] : [level(100), level(98.5, 3)],
			asks: short ? [level(100), level(101.5, 3)] : [level(101, 10)],
		},
	};
}

describe.each(["LONG", "SHORT"] as const)("P2.0r V1 — %s", (side) => {
	const short = side === "SHORT",
		sign = short ? -1 : 1;
	const watch = step(idle(), { ...begin, position: { ...position, side } });
	it("inclut le contact exact, consomme le bon côté sur deux niveaux et ne compte les frais qu’une fois", () => {
		const contact = step(watch, sample(short));
		const vwap = short ? 101 : 99;
		expect(contact).toMatchObject({
			status: "contact",
			code: "CONTACT",
			nextAt: null,
			misses: 0,
			samples: 1,
			contact: {
				requestAt: start,
				bookAt: start + 20,
				receivedAt: start + 80,
				ageMs: 60,
				roundTripMs: 80,
				bid: short ? 99 : 100,
				ask: short ? 100 : 101,
				quantity: 3,
				misses: 0,
				vwap,
				slippageBps: 100,
			},
		});
		for (const mark of [98, 102]) {
			const result = step(contact, { ...close, close: mark });
			const baseline = mark * (short ? 1.0002 : 0.9998);
			const proceeds = (price: number) => sign * price * 3 - price * 3 * 0.0006;
			expect(result).toMatchObject({
				status: "ended",
				code: "OBSERVED",
				complete: true,
				baselinePrice: baseline,
				contact: contact.contact,
			});
			expect(result.netDelta).toBeCloseTo(
				proceeds(vwap) - proceeds(baseline),
				10,
			);
		}
		expect(step(contact, { ...close, baselineStop: false })).toMatchObject({
			code: "OBSERVED",
			baselinePrice: null,
			netDelta: null,
		});
	});
	it("ne remplace pas un premier contact trop peu profond par un prix partiel ou ultérieur", () => {
		const first = sample(short);
		const levels = short ? first.book.asks : first.book.bids;
		levels[1]!.quantity = 2 - 1e-10;
		const shallow = step(watch, first);
		expect(shallow).toMatchObject({
			status: "contact",
			code: "INSUFFICIENT_DEPTH",
			contact: { quantity: 3, vwap: null, slippageBps: null },
		});
		expect(
			step(shallow, {
				...sample(short),
				requestAt: start + 5000,
				bookAt: start + 5010,
				receivedAt: start + 5020,
			}),
		).toBe(shallow);
		expect(step(shallow, close)).toMatchObject({
			code: "INSUFFICIENT_DEPTH",
			netDelta: null,
		});
	});
});
it("V1 — copie et gèle la position et le premier contact sans retenir le carnet", () => {
	const source = { ...position };
	const state = step(idle(), { ...begin, position: source });
	source.quantity = 999;
	source.stop = 1;
	expect(state.position).toEqual(position);
	expect(state.position).not.toBe(source);
	const event = sample();
	const contact = step(state, event);
	event.book.bids[0]!.price = 10;
	expect(contact.contact).toMatchObject({ vwap: 99, bid: 100, quantity: 3 });
	expect(contact.contact).not.toHaveProperty("book");
	for (const value of [state, state.position, contact, contact.contact])
		expect(Object.isFrozen(value)).toBe(true);
	expect(state).toMatchObject({
		status: "watching",
		contact: null,
		samples: 0,
	});
});
it("V1 — refuse livre vide, croisé, verrouillé, mal ordonné, quantité ou prix invalide même sur le côté non consommé", () => {
	const watch = step(idle(), begin),
		event = sample();
	for (const book of [
		null,
		{},
		{ ...event.book, bids: [] },
		...[
			[level(100)],
			[level(99)],
			[level(101), level(101)],
			[level(102), level(101)],
			[level(NaN)],
			[level(Infinity)],
			[level(101, 0)],
			[level(101, NaN)],
		].map((asks) => ({ ...event.book, asks })),
	]) {
		expect(step(watch, { ...event, book })).toMatchObject({
			status: "failed",
			code: "INVALID_BOOK",
			contact: null,
		});
	}
});
it("V1 — refuse les positions incohérentes, horloges non sûres et clôtures non positives", () => {
	for (const key of ["stop", "quantity"])
		for (const n of [0, -1, NaN, Infinity])
			expect(
				step(idle(), { ...begin, position: { ...position, [key]: n } }).code,
			).toBe("INVALID_POSITION");
	for (const patch of [
		{ productId: "DOGE-USD" },
		{ enteredAt: start + 1 },
		{ enteredAt: -1 },
		{ publishedAt: start - 1 },
		{ publishedAt: start + 300_000 },
		{ publishedAt: Infinity },
	])
		expect(
			step(idle(), { ...begin, position: { ...position, ...patch } }).code,
		).toBe("INVALID_POSITION");
	for (const patch of [
		{ start: 1 },
		{ start: NaN },
		{ start: Math.floor(Number.MAX_SAFE_INTEGER / start) * start },
		{ cadenceMs: 10_000 },
	])
		expect(step(idle(), { ...begin, ...patch }).code).toBe("INVALID_WINDOW");
	const watch = step(idle(), begin);
	for (const patch of [
		{ bookAt: start - 1 },
		{ bookAt: start + 81 },
		{ receivedAt: NaN },
		{ receivedAt: 600_000 },
		{ receivedAt: start + 0.5 },
	])
		expect(step(watch, { ...sample(), ...patch }).code).toBe("INVALID_TIME");
	for (const n of [0, -1, NaN, Infinity])
		expect(step(watch, { ...close, close: n }).code).toBe("INVALID_CLOSE");
});
it("V1 — même un carnet trop lent ancre l’heure de réception sans créer de contact", () => {
	const slow = step(step(idle(), begin), {
		...sample(),
		receivedAt: start + 6_000,
	});
	expect(slow).toMatchObject({
		status: "watching",
		misses: 1,
		lastReceivedAt: start + 6_000,
		lastBookAt: null,
	});
	const next = {
		...sample(),
		requestAt: start + 5_000,
		bookAt: start + 5_100,
		receivedAt: start + 5_999,
	};
	expect(step(slow, next)).toMatchObject({
		status: "failed",
		code: "INVALID_TIME",
		contact: null,
	});
	expect(step(slow, { ...next, receivedAt: start + 6_001 })).toMatchObject({
		status: "contact",
		complete: false,
		misses: 1,
	});
});
it("V1 — une erreur numérique ne devient jamais une profondeur insuffisante ou un écart exploitable", () => {
	const watch = step(idle(), {
		...begin,
		position: { ...position, side: "SHORT" },
	});
	const book = { bids: [level(99)], asks: [level(Number.MAX_VALUE, 3)] };
	expect(step(watch, { ...sample(true), book })).toMatchObject({
		status: "failed",
		code: "NUMERIC_RANGE",
		contact: null,
	});
	const extreme = step(idle(), {
		...begin,
		position: { ...position, side: "SHORT", stop: Number.MIN_VALUE },
	});
	expect(step(extreme, sample(true)).code).toBe("NUMERIC_RANGE");
	expect(
		step(step(watch, sample(true)), { ...close, close: Number.MAX_VALUE }),
	).toMatchObject({ status: "failed", code: "NUMERIC_RANGE", netDelta: null });
});
