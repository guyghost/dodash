import { describe, expect, it } from "vitest";
import { decodePublicPilot } from "./paper-abc-pilot.market.js";
import type { ParityRow } from "./paper-replay-parity.types.js";
import {
	decodePaperStopShadow as decode,
	paperStopShadowRequests as requests,
	resolvePaperStopShadow as resolve,
} from "./paper-stop-shadow.js";

const closeAt = Date.UTC(2026, 11, 22),
	interval = 300_000,
	now = closeAt + 60_000;
const coins = ["BTC", "ETH", "SOL", "XRP"];
function snapshots() {
	return coins.map((s) =>
		Array.from({ length: 212 }, (_, i) => {
			const t = closeAt - (212 - i) * interval;
			return {
				s,
				i: "5m",
				t,
				T: t + interval - 1,
				o: "100",
				h: "101",
				l: "99",
				c: "100.5",
				n: 2,
				v: String(i),
			};
		}),
	);
}
function flat(): ParityRow[] {
	return coins.map((coin) => ({
		productId: `${coin}-USD`,
		closeAt,
		signals: [],
		settlements: [],
		order: null,
		admission: "NO_ACTION",
		rejection: null,
		reservation: 0,
		dueAt: null,
		cash: 10000,
		positionQuantity: 0,
		averagePrice: 0,
		equity: 10000,
		realizedPnl: 0,
		dailyPnl: 0,
		lastTradeAt: null,
		protection: null,
		grossExposure: null,
	}));
}
function holding(
	side: "LONG" | "SHORT",
	enteredAt: number,
): Partial<ParityRow> {
	const long = side === "LONG";
	return {
		positionQuantity: long ? 1.5 : -2,
		averagePrice: 100,
		lastTradeAt: enteredAt,
		protection: {
			side,
			averagePrice: 100,
			enteredAt,
			extremePrice: long ? 101 : 99,
			stopLossPrice: long ? 98 : 102,
			takeProfitPrice: long ? 105 : 95,
		},
	};
}
const plan = (rows: ParityRow[], publishedAt = now) =>
	resolve({ now, publishedAt, rows });

describe("V1 — instantané C, fenêtres publiques simulées", () => {
	it("borne le départ à +60…180 s incluses et exclut la bougie en cours", () => {
		for (const offset of [60_000, 60_001, 179_999, 180_000])
			expect(requests(closeAt + offset)).toEqual(
				coins.map((coin) => ({
					type: "candleSnapshot",
					req: {
						coin,
						interval: "5m",
						startTime: closeAt - 212 * interval,
						endTime: closeAt - 1,
					},
				})),
			);
		for (const time of [
			closeAt,
			now - 1,
			closeAt + 180_001,
			closeAt + interval + 59_999,
			now + 0.1,
			NaN,
			Infinity,
			Number.MAX_SAFE_INTEGER,
			211 * interval + 60_000,
		]) {
			expect(requests(time)).toBeNull();
			expect(decode(time, [])).toBe("OUTSIDE_WINDOW");
			expect(resolve({ now: time, publishedAt: time, rows: flat() })).toBe(
				"OUTSIDE_WINDOW",
			);
		}
		expect(requests(212 * interval + 60_000)?.[0]?.req.startTime).toBe(0);
	});
	it("reconstruit 12 fenêtres de 201 sur quatre produits en traversant minuit, sans modifier les entrées", () => {
		const raw = snapshots(),
			windows = decode(closeAt + 180_000, raw);
		if (typeof windows === "string") throw Error(windows);
		expect(windows).toHaveLength(12);
		for (const [i, batch] of windows.entries()) {
			const close = closeAt - (11 - i) * interval;
			expect(batch.close).toBe(close);
			expect(batch).toEqual(
				decodePublicPilot(
					close + 60_000,
					raw.map((x) => x.slice(i, i + 201)),
				),
			);
			for (const [j, series] of batch.series.entries()) {
				expect(series.productId).toBe(`${coins[j]}-USD`);
				expect(series.candles).toHaveLength(201);
				expect(series.candles[0]).toMatchObject({
					start: close - 201 * interval,
					volume: i,
				});
				expect(series.candles.at(-1)).toMatchObject({
					start: close - interval,
					volume: 200 + i,
				});
			}
		}
		expect(raw).toEqual(snapshots());
	});
	it("refuse la source absente, y compris la dernière bougie manquante", () => {
		const raw = snapshots();
		raw[3]!.pop();
		for (const response of [
			[],
			raw.slice(0, 3),
			[...raw.slice(0, 3), null],
			[...raw.slice(0, 3), []],
			raw,
		])
			expect(decode(now, response)).toBe("SOURCE_UNAVAILABLE");
	});
	it("ne tronque ni ne réordonne : identité, longueur, trous, timestamps et OHLC de chaque pas", () => {
		const raw = snapshots();
		expect(decode(now, [...raw, raw[0]])).toBe("INVALID_GRID");
		expect(decode(now, [...raw].reverse())).toBe("INVALID_GRID");
		expect(decode(now, [...raw.slice(0, 3), {}])).toBe("INVALID_GRID");
		expect(decode(now, [...raw.slice(0, 3), [...raw[3]!, raw[3]![211]]])).toBe(
			"INVALID_GRID",
		);
		for (const i of [0, 199, 200, 205, 211]) {
			const broken = snapshots();
			broken[2]![i]!.T++;
			expect(decode(now, broken)).toBe("INVALID_GRID");
		}
		const missing = snapshots();
		missing[1]!.splice(204, 1);
		expect(decode(now, missing)).toBe("INVALID_GRID");
		raw[0] = [];
		raw[3]![211]!.l = "101";
		expect(decode(now, raw)).toBe("INVALID_GRID");
	});
	it("ne publie pas une réservation LIMIT comme position et refuse les protections résiduelles", () => {
		const rows = flat();
		Object.assign(rows[0]!, {
			admission: "APPROVED",
			order: {
				clientOrderId: "pending",
				side: "BUY",
				quantity: 1,
				type: "LIMIT",
				limitPrice: 100,
			},
			reservation: 100,
			dueAt: closeAt + interval,
		});
		expect(plan(rows)).toEqual({ status: "FLAT", closeAt, positions: [] });
		rows[0]!.protection = holding("LONG", closeAt).protection!;
		expect(plan(rows)).toBe("INVALID_POSITION");
		rows[0]!.protection = null;
		rows[0]!.averagePrice = 100;
		expect(plan(rows)).toBe("INVALID_POSITION");
	});
	it("publie uniquement les protections LONG et SHORT exécutées, quantités absolues et ancrages originaux", () => {
		const rows = flat();
		Object.assign(rows[0]!, holding("LONG", closeAt - 11 * interval));
		Object.assign(rows[3]!, holding("SHORT", closeAt + 1));
		const before = structuredClone(rows);
		const result = plan(rows);
		rows[0]!.positionQuantity = 2;
		expect(result).toEqual({
			status: "OBSERVE",
			closeAt,
			positions: [
				{
					productId: "BTC-USD",
					side: "LONG",
					quantity: 1.5,
					enteredAt: closeAt - 11 * interval,
					stop: 98,
				},
				{
					productId: "XRP-USD",
					side: "SHORT",
					quantity: 2,
					enteredAt: closeAt + 1,
					stop: 102,
				},
			],
		});
		expect(plan(before)).toEqual(result);
	});
	it("exige les quatre dernières décisions synchronisées, sans doublon ni substitution", () => {
		const rows = flat();
		for (const malformed of [
			rows.slice(1),
			[...rows, rows[0]!],
			[...rows].reverse(),
			[rows[1]!, ...rows.slice(1)],
		])
			expect(plan(malformed)).toBe("INVALID_STEP");
		rows[2]!.closeAt -= interval;
		expect(plan(rows)).toBe("INVALID_STEP");
	});
	it("refuse sens, quantité, moyenne, stop, horodatage et protection incohérents", () => {
		const long = holding("LONG", closeAt);
		for (const patch of [
			{ positionQuantity: -1 },
			{ positionQuantity: Infinity },
			{ positionQuantity: NaN },
			{ lastTradeAt: null },
			{ averagePrice: 101 },
			{ protection: null },
			{ protection: { ...long.protection, stopLossPrice: 0 } },
			...[
				closeAt - 12 * interval,
				closeAt + 2,
				closeAt - 1,
				closeAt + interval,
				NaN,
			].map((t) => holding("LONG", t)),
		]) {
			const rows = flat();
			Object.assign(rows[0]!, long, patch);
			expect(plan(rows)).toBe("INVALID_POSITION");
		}
	});
	it("fige la clôture à la demande, contrôle la monotonie et les 45 s de préparation incluses", () => {
		const rows = flat();
		for (const offset of [0, 45_000]) {
			const start = closeAt + 180_000;
			expect(
				resolve({ now: start, rows, publishedAt: start + offset }),
			).toEqual({ status: "FLAT", closeAt, positions: [] });
		}
		for (const t of [
			now - 1,
			now + 45_001,
			now + 0.5,
			NaN,
			Infinity,
			closeAt + interval - 59_999,
		])
			expect(plan(rows, t)).toBe("EXPIRED");
	});
});
