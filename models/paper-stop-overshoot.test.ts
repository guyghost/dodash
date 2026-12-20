import { describe, expect, it } from "vitest";
import { resolvePaperStopOvershoot as resolve } from "./paper-stop-overshoot.js";

const bar = Object.freeze({
	start: 300_000,
	open: 100,
	high: 108,
	low: 92,
	close: 101,
});
const input = Object.freeze({
	side: "LONG",
	entryAt: bar.start,
	stop: 95,
	bar,
});

describe.each([
	{
		side: "LONG",
		stop: 95,
		extreme: 92,
		gap: 93,
		rebound: 104,
		ordinary: 0.9998,
		stress: 0.9994,
	},
	{
		side: "SHORT",
		stop: 105,
		extreme: 108,
		gap: 107,
		rebound: 96,
		ordinary: 1.0002,
		stress: 1.0006,
	},
])(
	"P2.0q V1 — $side",
	({ side, stop, extreme, gap, rebound, ordinary, stress }) => {
		it("inclut le contact exact et conserve le rebond favorable au témoin", () => {
			const exact = Object.freeze({
				...bar,
				close: rebound,
				...(side === "LONG" ? { low: stop } : { high: stop }),
			});
			const observed = Object.freeze({ ...input, side, stop, bar: exact });
			const before = structuredClone(observed);
			expect(resolve(observed)).toEqual({
				kind: "TOUCHED",
				prices: {
					C: rebound * ordinary,
					TRIGGER: stop * ordinary,
					STRESS: stop * stress,
					EXTREME: stop * ordinary,
				},
			});
			expect(observed).toEqual(before);
		});
		it("utilise le seuil pour le franchissement intrabougie et l’ouverture en cas de gap", () => {
			for (const open of [bar.open, stop, gap]) {
				const reference = open === gap ? gap : stop;
				expect(
					resolve({
						...input,
						side,
						stop,
						entryAt: 0,
						bar: { ...bar, open, close: rebound },
					}),
				).toEqual({
					kind: "TOUCHED",
					prices: {
						C: rebound * ordinary,
						TRIGGER: reference * ordinary,
						STRESS: reference * stress,
						EXTREME: extreme * ordinary,
					},
				});
			}
		});
		it("sans contact conserve exactement la clôture à 2 pb, même pour le stress", () => {
			const price = bar.close * ordinary;
			expect(
				resolve({ ...input, side, stop: side === "LONG" ? 91.99 : 108.01 }),
			).toEqual({
				kind: "UNCHANGED",
				prices: { C: price, TRIGGER: price, STRESS: price, EXTREME: price },
			});
		});
	},
);

it("V1 — refuse le sens inconnu, les dates non sûres et une entrée même 1 ms après l’ouverture", () => {
	expect(resolve({ ...input, side: "BUY" })).toEqual({
		kind: "INVALID",
		code: "INVALID_SIDE",
	});
	expect(resolve({ ...input, entryAt: bar.start + 1 })).toEqual({
		kind: "INVALID",
		code: "LATE_ENTRY",
	});
	for (const t of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
		expect(resolve({ ...input, entryAt: t })).toEqual({
			kind: "INVALID",
			code: "INVALID_TIME",
		});
		expect(resolve({ ...input, bar: { ...bar, start: t } })).toEqual({
			kind: "INVALID",
			code: "INVALID_TIME",
		});
	}
	expect(
		resolve({ ...input, entryAt: 0, bar: { ...bar, start: 0 } }).kind,
	).toBe("TOUCHED");
});
it("V1 — valide tous les prix et les deux extrémités du corps, même sans contact", () => {
	for (const n of [0, -1, NaN, Infinity, -Infinity]) {
		expect(resolve({ ...input, stop: n })).toEqual({
			kind: "INVALID",
			code: "INVALID_PRICE",
		});
		for (const key of ["open", "high", "low", "close"])
			expect(resolve({ ...input, stop: 1, bar: { ...bar, [key]: n } })).toEqual(
				{ kind: "INVALID", code: "INVALID_PRICE" },
			);
	}
	for (const change of [
		{ open: 109 },
		{ open: 91 },
		{ close: 109 },
		{ close: 91 },
		{ low: 109, high: 92 },
	])
		expect(resolve({ ...input, stop: 1, bar: { ...bar, ...change } })).toEqual({
			kind: "INVALID",
			code: "INVALID_OHLC",
		});
});
it("V1 — abandonne si un seul prix simulé déborde, sans résultat partiel", () => {
	const max = Number.MAX_VALUE;
	const short = { ...input, side: "SHORT", stop: 105 };
	for (const change of [
		{ high: max },
		{ high: max / 1.0004, open: max / 1.0004 },
		{ high: max, close: max },
	])
		expect(resolve({ ...short, bar: { ...bar, ...change } })).toEqual({
			kind: "INVALID",
			code: "INVALID_RESULT",
		});
});
