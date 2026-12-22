import { describe, expect, it } from "vitest";
import type { ParityRow } from "./paper-replay-parity.types.js";
import {
	initialPaperStopCloud,
	resolvePaperStopCloud,
} from "./paper-stop-cloud.js";
import {
	paperStopPilotRequests as requests,
	resolvePaperStopPilot as resolve,
} from "./paper-stop-pilot.js";
import {
	paperStopShadowRequests,
	resolvePaperStopShadow,
} from "./paper-stop-shadow.js";

const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"];
const first = Date.UTC(2026, 11, 22),
	last = Date.UTC(2026, 11, 22, 23, 55);
const now = first + 60000,
	publishedAt = now + 12345;
function flat(closeAt = first): ParityRow[] {
	return products.map((productId) => ({
		productId,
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

describe("P2.1d V1 — instantané supervisé", () => {
	it("conserve les quatre demandes P2.0v et borne le départ du premier au dernier créneau UTC", () => {
		for (const closeAt of [first, first + 300000, last])
			for (const age of [60000, 60001, 119999, 120000]) {
				const now = closeAt + age;
				const calls = requests(now);
				expect(calls).toEqual(paperStopShadowRequests(now));
				expect(calls).toHaveLength(4);
				expect(calls![0]!.req).toMatchObject({
					startTime: closeAt - 212 * 300000,
					endTime: closeAt - 1,
				});
				expect(
					resolve({ now, publishedAt: now + 45000, rows: flat(closeAt) }),
				).toMatchObject({ status: "FLAT", closeAt });
			}
	});
	it("refuse les autres jours, les horaires non entiers et les départs hors fenêtre avant toute projection", () => {
		for (const time of [
			first - 300000 + 60000,
			last + 300000 + 60000,
			first,
			now - 1,
			now + 0.5,
			first + 120001,
			first + 180000,
			last + 120001,
			NaN,
			Infinity,
		]) {
			expect(requests(time)).toBeNull();
			expect(resolve({ now: time, publishedAt: time, rows: [] })).toBe(
				"OUTSIDE_WINDOW",
			);
		}
		expect(paperStopShadowRequests(first + 120001)).not.toBeNull();
	});
	it("publie quatre positions nulles à plat, sans transformer une réservation en exposition", () => {
		const rows = flat();
		Object.assign(rows[2]!, {
			admission: "APPROVED",
			reservation: 100,
			dueAt: first + 300000,
			order: {
				clientOrderId: "pending",
				type: "LIMIT",
				side: "BUY",
				quantity: 1,
				limitPrice: 100,
			},
		});
		expect(resolve({ now, publishedAt, rows })).toEqual({
			status: "FLAT",
			closeAt: first,
			positions: [],
			publications: products.map((productId) => ({
				type: "PUBLISH",
				productId,
				sessionId: `LOCAL-STOP-${productId}`,
				revision: 12,
				closeAt: first,
				publishedAt,
				position: null,
			})),
		});
	});
	it("transmet au relais uniquement les ancrages LONG et SHORT et l’heure réelle de fin de calcul", () => {
		const rows = flat();
		for (const [index, side] of [
			[1, "SHORT"],
			[2, "LONG"],
		] as const) {
			const long = side === "LONG",
				enteredAt = long ? first + 1 : first - 300000;
			Object.assign(rows[index]!, {
				positionQuantity: long ? 1.5 : -2,
				averagePrice: 100,
				lastTradeAt: enteredAt,
				protection: {
					side,
					enteredAt,
					averagePrice: 100,
					extremePrice: long ? 101 : 99,
					stopLossPrice: long ? 98 : 102,
					takeProfitPrice: long ? 105 : 95,
				},
			});
		}
		const input = { now, publishedAt, rows };
		const result = resolve(input);
		if (typeof result === "string") throw Error(result);
		const { publications, ...plan } = result;
		expect(plan).toEqual(resolvePaperStopShadow(input));
		expect(plan.status).toBe("OBSERVE");
		expect(publications.map((p) => p.position)).toEqual([
			null,
			{ side: "SHORT", quantity: 2, enteredAt: first - 300000, stop: 102 },
			{ side: "LONG", quantity: 1.5, enteredAt: first + 1, stop: 98 },
			null,
		]);
		for (const [i, p] of publications.entries()) {
			const id = products[i]!;
			const cloud = resolvePaperStopCloud(
				initialPaperStopCloud(`LOCAL-STOP-${id}`, id),
				p,
			);
			expect(cloud).toMatchObject({
				status: p.position ? "watching" : "flat",
				attempts: 0,
				relay: {
					revision: 12,
					closeAt: first,
					publishedAt,
					position: p.position,
				},
			});
		}
	});
	it("conserve les refus P2.0v sans projection partielle", () => {
		const rows = flat();
		for (const at of [now - 1, now + 45001, now + 0.5, NaN])
			expect(resolve({ now, publishedAt: at, rows })).toBe("EXPIRED");
		for (const invalid of [
			rows.slice(1),
			[...rows].reverse(),
			flat(first - 300000),
		])
			expect(resolve({ now, publishedAt, rows: invalid })).toBe("INVALID_STEP");
		rows[3]!.positionQuantity = 1;
		expect(resolve({ now, publishedAt, rows })).toBe("INVALID_POSITION");
	});
});
