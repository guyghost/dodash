import { describe, expect, it } from "vitest";
import { resolvePaperStopMarket as resolve } from "./paper-stop-market.js";

const slotAt = 30_000;
const level = (px: string, sz = "1.0") => ({ px, sz, n: 1 });
const bids = [level("99.0"), level("98", "2")],
	asks = [level("101"), level("103", "3")];
const raw = { coin: "BTC", time: slotAt + 100, levels: [bids, asks] };
const input = {
	coin: "BTC",
	slotAt,
	sentAt: slotAt + 50,
	receivedAt: slotAt + 200,
	previousBookAt: null,
	raw,
	quantity: 2,
};
type Input = Parameters<typeof resolve>[0];
function rejected(patch: Partial<Input>, code = "INVALID_BOOK") {
	expect(resolve({ ...input, ...patch })).toEqual({ ok: false, code });
}

describe("P2.0s V1 — validation locale L2", () => {
	it.each(["BTC", "ETH", "SOL", "XRP"])(
		"%s : normalise le carnet et calcule le spread et les VWAP sans mutation",
		(coin) => {
			const sample = structuredClone({ ...input, coin, raw: { ...raw, coin } });
			const before = structuredClone(sample);
			const result = resolve(sample);
			expect(result).toEqual({
				ok: true,
				bookAt: slotAt + 100,
				mid: 100,
				spreadBps: 200,
				sellVwap: 98.5,
				buyVwap: 102,
				book: {
					bids: [
						{ price: 99, quantity: 1 },
						{ price: 98, quantity: 2 },
					],
					asks: [
						{ price: 101, quantity: 1 },
						{ price: 103, quantity: 3 },
					],
				},
			});
			expect(sample).toEqual(before);
			sample.raw.levels[0]![0]!.px = "1";
			if (!result.ok) throw Error(result.code);
			expect(result.book.bids[0]?.price).toBe(99);
		},
	);
	it("ne complète ni une quantité absente ni une profondeur insuffisante, indépendamment par côté", () => {
		expect(resolve({ ...input, quantity: null })).toMatchObject({
			ok: true,
			mid: 100,
			sellVwap: null,
			buyVwap: null,
		});
		expect(resolve({ ...input, quantity: 4 })).toMatchObject({
			ok: true,
			sellVwap: null,
			buyVwap: 102.5,
		});
		expect(
			resolve({ ...input, raw: { ...raw, levels: [bids, asks.slice(0, 1)] } }),
		).toMatchObject({ ok: true, sellVwap: 98.5, buyVwap: null });
		expect(resolve({ ...input, quantity: 4 + 1e-12 })).toMatchObject({
			ok: true,
			sellVwap: null,
			buyVwap: null,
		});
		for (const quantity of [0, -1, NaN, Infinity])
			rejected({ quantity }, "INVALID_QUANTITY");
	});
	it("borne publication, âge et délai total depuis le créneau, indépendamment du départ", () => {
		const boundary = {
			sentAt: slotAt + 500,
			receivedAt: slotAt + 2000,
			raw: { ...raw, time: slotAt },
			previousBookAt: slotAt - 1,
		};
		expect(resolve({ ...input, ...boundary }).ok).toBe(true);
		expect(
			resolve({
				...input,
				slotAt: 0,
				sentAt: 0,
				receivedAt: 0,
				raw: { ...raw, time: 0 },
			}).ok,
		).toBe(true);
		rejected({ ...boundary, sentAt: slotAt + 501 }, "LATE_SEND");
		rejected({ ...boundary, receivedAt: slotAt + 2001 }, "TIMEOUT");
		rejected({ ...boundary, raw: { ...raw, time: slotAt - 1 } }, "STALE_BOOK");
		for (const previousBookAt of [slotAt, slotAt + 1])
			rejected({ ...boundary, previousBookAt }, "NON_INCREASING_BOOK");
		for (const patch of [
			{ slotAt: slotAt + 1 },
			{ sentAt: slotAt - 1 },
			{ receivedAt: slotAt + 49 },
			{ raw: { ...raw, time: input.receivedAt + 1 } },
		])
			rejected(patch, "INVALID_TIME");
		for (const time of [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
			for (const key of ["slotAt", "sentAt", "receivedAt", "previousBookAt"])
				rejected({ [key]: time }, "INVALID_TIME");
			rejected({ raw: { ...raw, time } }, "INVALID_TIME");
		}
	});
	it("rejette un autre actif et toute forme incomplète, ambiguë ou sans les deux côtés", () => {
		for (const coin of ["btc", "BTC-USD", "DOGE"])
			rejected({ coin, raw: { ...raw, coin } }, "INVALID_COIN");
		rejected({ coin: "ETH" }, "INVALID_COIN");
		for (const value of [
			null,
			[],
			{},
			{ ...raw, extra: true },
			...[
				[bids],
				[bids, asks, asks],
				[[], asks],
				[bids, []],
				[bids, [null]],
				[bids, [{ ...level("102"), extra: 1 }]],
			].map((levels) => ({ ...raw, levels })),
		])
			rejected({ raw: value });
	});
	it("exige des décimaux positifs stricts et un nombre entier sûr d’ordres sur toute la profondeur", () => {
		for (const value of [
			"",
			" 1",
			"1 ",
			"+1",
			"-1",
			"01",
			"1.",
			".5",
			"0",
			"0.0",
			"1e2",
			"0x10",
			"NaN",
			"Infinity",
			"9".repeat(400),
			`0.${"0".repeat(400)}1`,
			1,
			null,
		]) {
			for (const key of ["px", "sz"])
				rejected({
					raw: {
						...raw,
						levels: [bids, [level("101"), { ...level("102"), [key]: value }]],
					},
				});
		}
		for (const n of [
			0,
			-1,
			1.5,
			"1",
			NaN,
			Infinity,
			Number.MAX_SAFE_INTEGER + 1,
		])
			rejected({ raw: { ...raw, levels: [[{ ...level("99"), n }], asks] } });
	});
	it("borne chaque côté à 20 sans trier ni accepter les croisements, verrouillages ou doublons", () => {
		const many = Array.from({ length: 21 }, (_, i) => level(String(99 - i)));
		expect(
			resolve({ ...input, raw: { ...raw, levels: [many.slice(0, 20), asks] } })
				.ok,
		).toBe(true);
		for (const levels of [
			[many, asks],
			[bids.toReversed(), asks],
			[bids, asks.toReversed()],
			[bids, [level("99")]],
			[bids, [level("98")]],
			[bids, [level("101"), level("101")]],
		])
			rejected({ raw: { ...raw, levels } });
	});
	it("ne conserve aucun prix en cas de débordement du milieu ou de la consommation sur un seul côté", () => {
		const huge = `1${"0".repeat(308)}`;
		rejected(
			{
				quantity: null,
				raw: {
					...raw,
					levels: [[level(huge)], [level(`12${"0".repeat(307)}`)]],
				},
			},
			"NUMERIC_RANGE",
		);
		rejected(
			{ raw: { ...raw, levels: [bids, [level(huge, "2")]] } },
			"NUMERIC_RANGE",
		);
	});
});
