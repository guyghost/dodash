import { describe, expect, it } from "vitest";
import { ABC_EXPERIMENT as grid } from "./paper-abc-experiment.calendar.js";
import type { PaperStopBridgeSummary as Summary } from "./paper-stop-bridge.js";
import { resolvePaperStopComparison as compare } from "./paper-stop-comparison.js";

const clear = {
	samples: 19,
	misses: 0,
	complete: true,
	contact: null,
	netDelta: null,
};
const absent = { ...clear, complete: false, samples: 0 };
function trade(
	index: number,
	fastPrice = 99,
	slowPrice = 98,
	short = false,
): Summary {
	const revision = 2 * index + 1,
		enteredAt = grid.startAt + revision * grid.intervalMs;
	const stop = short ? 101 : 99;
	const track = (vwap: number, offset: number) => {
		const requestAt = enteredAt + offset;
		const contact = {
			requestAt,
			receivedAt: requestAt + 30,
			bookAt: requestAt + 5,
			ageMs: 25,
			roundTripMs: 30,
			bid: short ? vwap - 1 : vwap,
			ask: short ? vwap : vwap + 1,
			quantity: 2,
			misses: 0,
			vwap,
			slippageBps: (Math.abs(stop - vwap) * 10000) / stop,
			revision,
			stop,
		};
		// Reconstituer le cash de sortie indépendamment de la formule du pont.
		const cash = (short ? -1 : 1) * 2 * vwap - 2 * vwap * 0.0006;
		const actual = (short ? -1 : 1) * 2 * 97 - 0.08;
		return {
			samples: 1,
			misses: 0,
			complete: true,
			contact,
			netDelta: cash - actual,
		};
	};
	return {
		productId: "BTC-USD",
		entryId: `in-${index}`,
		exitId: `out-${index}`,
		enteredAt,
		exitedAt: enteredAt + grid.intervalMs + 1,
		side: short ? "SHORT" : "LONG",
		entryPrice: 100,
		exitPrice: 97,
		entryFee: 0.02,
		exitFee: 0.08,
		quantity: 2,
		missingPublication: false,
		paperNet: short ? 5.9 : -6.1,
		fast: track(fastPrice, 5000),
		slow: track(slowPrice, 15000),
	};
}
function accepted(rows: readonly Summary[]) {
	const result = compare(rows);
	if (!result.ok) throw Error(result.code);
	return result;
}
const invalid = { ok: false, code: "INVALID_SUMMARY" };
const range = { ok: false, code: "NUMERIC_RANGE" };
const duplicate = { ok: false, code: "DUPLICATE" };
const emptyPair = {
	count: 0,
	paperNet: null,
	fastDelta: null,
	slowDelta: null,
	difference: null,
	better: 0,
	worse: 0,
	equal: 0,
};

describe("V1 — comparaison des protections à dénominateur commun", () => {
	it("ne transforme jamais un échantillon vide en économie nulle", () => {
		expect(accepted([])).toMatchObject({
			closed: 0,
			paperNet: 0,
			paired: emptyPair,
		});
		const archive = {
			...trade(0),
			fast: absent,
			slow: absent,
			missingPublication: true,
		};
		expect(accepted([archive])).toMatchObject({
			closed: 1,
			paperNet: -6.1,
			paired: emptyPair,
			pairs: { INCOMPLETE: { INCOMPLETE: 1 } },
		});
	});
	it("distingue les contacts asymétriques, les trous et le premier prix indisponible", () => {
		const rebound = { ...trade(0), slow: clear };
		const gap = trade(1);
		const thin = trade(2);
		const shallow = {
			...thin.fast,
			contact: { ...thin.fast.contact!, vwap: null, slippageBps: null },
			netDelta: null,
		};
		const report = accepted([
			rebound,
			{
				...gap,
				fast: {
					...gap.fast,
					complete: false,
					misses: 1,
					contact: { ...gap.fast.contact!, misses: 1 },
				},
			},
			{ ...thin, fast: shallow, slow: clear },
			{ ...trade(3), fast: clear, slow: clear },
		]);
		expect(report.fast).toEqual({
			INCOMPLETE: 1,
			NO_CONTACT: 1,
			INSUFFICIENT_DEPTH: 1,
			PRICED: 1,
		});
		expect(report.slow).toEqual({
			INCOMPLETE: 0,
			NO_CONTACT: 3,
			INSUFFICIENT_DEPTH: 0,
			PRICED: 1,
		});
		expect(report.pairs.PRICED.NO_CONTACT).toBe(1);
		expect(report.pairs.INSUFFICIENT_DEPTH.NO_CONTACT).toBe(1);
		expect(report.pairs.INCOMPLETE.PRICED).toBe(1);
		expect(report.pairs.NO_CONTACT.NO_CONTACT).toBe(1);
		expect(
			Object.values(report.pairs)
				.flatMap(Object.values)
				.reduce((n, v) => n + v, 0),
		).toBe(4);
		expect(report.paired).toEqual(emptyPair);
	});
	it("exclut une observation après trou même si son VWAP est chiffrable et vérifie son diagnostic", () => {
		const row = trade(0);
		const fast = { ...row.fast, complete: false, misses: 1 };
		expect(accepted([{ ...row, fast }]).paired).toEqual(emptyPair);
		expect(compare([{ ...row, fast: { ...fast, netDelta: 0 } }])).toEqual(
			invalid,
		);
		expect(compare([{ ...row, fast: { ...fast, netDelta: null } }])).toEqual(
			invalid,
		);
		expect(compare([{ ...row, missingPublication: true }])).toEqual(invalid);
	});
	it("compare les deux cadences aux mêmes sorties LONG et SHORT, malgré des frais de sortie différents de 6 pb", () => {
		const rows = [
			trade(0),
			trade(1, 103, 101, true),
			trade(2, 98, 98),
			{ ...trade(3), slow: clear },
		];
		const before = structuredClone(rows);
		const { paperNet, paired, closed, pairs } = accepted(rows);
		expect(closed).toBe(4);
		expect(pairs.PRICED.PRICED).toBe(3);
		expect(paperNet).toBeCloseTo(-12.4, 12);
		expect(paired).toMatchObject({ count: 3, better: 1, worse: 1, equal: 1 });
		expect(paired.paperNet).toBeCloseTo(-6.3, 12);
		const fast = 4 - 12 + 2 + 3 * 0.08 - 2 * (99 + 103 + 98) * 0.0006;
		const slow = 2 - 8 + 2 + 3 * 0.08 - 2 * (98 + 101 + 98) * 0.0006;
		expect(paired.fastDelta).toBeCloseTo(fast, 12);
		expect(paired.slowDelta).toBeCloseTo(slow, 12);
		expect(paired.difference).toBeCloseTo(fast - slow, 12);
		expect(rows).toEqual(before);
	});
	it("détecte toute réutilisation par produit sans confondre deux actifs", () => {
		const a = trade(0),
			b = trade(1);
		for (const other of [
			a,
			{ ...b, entryId: a.entryId },
			{ ...b, exitId: a.exitId },
			{ ...b, entryId: a.exitId },
		])
			expect(compare([a, other])).toEqual(duplicate);
		expect(accepted([a, { ...a, productId: "XRP-USD" }]).paired.count).toBe(2);
	});
	it("vérifie la chronologie par produit sans exiger un ordre global des sorties", () => {
		const first = trade(0),
			second = trade(1);
		expect(accepted([second, first]).closed).toBe(2);
		expect(compare([{ ...first, exitedAt: second.enteredAt }, second])).toEqual(
			invalid,
		);
		expect(
			compare([{ ...first, fast: { ...first.fast, samples: 3 } }]),
		).toEqual(invalid);
	});
	it("refuse les identités, montants, sens et dates incompatibles avec le journal C", () => {
		const row = trade(0);
		for (const patch of [
			{ productId: "BTC" },
			{ entryId: " " },
			{ exitId: row.entryId },
			{ entryFee: -1 },
			{ exitFee: NaN },
			{ entryPrice: 0 },
			{ exitPrice: Infinity },
			{ quantity: -2 },
			{ side: "SHORT" as const },
			{ exitedAt: row.enteredAt },
			{ enteredAt: grid.startAt },
			{ exitedAt: grid.endAt + 2 },
		])
			expect(compare([{ ...row, ...patch }])).toEqual(invalid);
	});
	it("refuse une chronologie, une profondeur ou des compteurs impossibles", () => {
		const row = trade(0),
			fast = row.fast,
			c = fast.contact!;
		for (const patch of [
			{ samples: -1 },
			{ samples: 0 },
			{ misses: 0.5 },
			{ samples: 61 },
			{ contact: null },
			{ netDelta: null },
		])
			expect(compare([{ ...row, fast: { ...fast, ...patch } }])).toEqual(
				invalid,
			);
		for (const patch of [
			{ quantity: 1 },
			{ revision: 2 },
			{ misses: 1 },
			{ bid: c.ask },
			{ stop: 98 },
			{ bookAt: c.bookAt + 1 },
			{ requestAt: c.requestAt + 1 },
			{ ageMs: -1 },
			{ vwap: null },
			{ slippageBps: 1 },
		])
			expect(
				compare([{ ...row, fast: { ...fast, contact: { ...c, ...patch } } }]),
			).toEqual(invalid);
		expect(compare([{ ...row, slow: fast }])).toEqual(invalid);
	});
	it("vérifie la tolérance absolue du net et des deux écarts avant agrégation", () => {
		const row = trade(0);
		for (const error of [5e-9, -5e-9, 2e-8, -2e-8]) {
			for (const change of [
				{ paperNet: row.paperNet + error },
				{ fast: { ...row.fast, netDelta: row.fast.netDelta! + error } },
				{ slow: { ...row.slow, netDelta: row.slow.netDelta! + error } },
			])
				expect(compare([{ ...row, ...change }]).ok).toBe(
					Math.abs(error) < 1e-8,
				);
		}
	});
	it("refuse les débordements par position et au cumul sans bilan partiel", () => {
		const row = trade(0);
		expect(compare([{ ...row, paperNet: NaN }])).toEqual(range);
		expect(compare([{ ...row, quantity: Number.MAX_VALUE }])).toEqual(range);
		expect(
			compare([{ ...row, slow: { ...row.slow, netDelta: Infinity } }]),
		).toEqual(range);
		const large = (i: number) => ({
			...trade(i),
			fast: absent,
			slow: absent,
			missingPublication: true,
			quantity: 1,
			exitPrice: 1e308,
			paperNet: 1e308,
		});
		expect(accepted([large(0)]).paperNet).toBe(1e308);
		expect(compare([large(0), large(1)])).toEqual(range);
	});
});
