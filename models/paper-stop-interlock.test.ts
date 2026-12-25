import { describe, expect, it } from "vitest";
import {
	initialStopInterlock as init,
	resolveStopInterlock as step,
} from "./paper-stop-interlock.js";
import type { StopInterlockEvent as Event } from "./paper-stop-interlock.types.js";

const productId = "SOL-USD",
	closeAt = Date.UTC(2026, 11, 23, 12),
	slotAt = closeAt + 300_000;
const long = {
	side: "LONG",
	enteredAt: closeAt,
	quantity: 2,
	stop: 100,
} as const;
const short = { ...long, side: "SHORT", stop: 101 } as const;
const publish = {
	type: "PUBLISH",
	productId,
	revision: 12,
	closeAt,
	publishedAt: slotAt - 1,
	position: long,
} as const;
const begin = { type: "BEGIN", now: slotAt } as const;
const token = { revision: 12, generation: 1 };
const result = {
	type: "RESULT",
	token,
	productId,
	revision: 13,
	closeAt: slotAt,
	publishedAt: slotAt,
	position: { ...long, stop: 101 },
} as const;
const watching = step(init(), publish),
	computing = step(watching, begin);
function book(at = slotAt, bid = 100, quantity = "1") {
	const level = (p: number) => ({ px: String(p), sz: quantity, n: 1 });
	return {
		type: "BOOK",
		productId,
		...token,
		slotAt: at,
		sentAt: at + 1,
		receivedAt: at + 30,
		raw: {
			coin: "SOL",
			time: at + 5,
			levels: [
				[level(bid), level(bid - 1)],
				[level(bid + 1), level(bid + 2)],
			],
		},
	} as const;
}
describe("P2.1l V1 — priorité à la clôture paper", () => {
	it.each([
		[long, 99.5],
		[short, 101.5],
	] as const)(
		"clôture $0.side à égalité du stop au VWAP intégral, sans recalcul",
		(position, vwap) => {
			const s = step(init(), { ...publish, position }),
				closed = step(s, book());
			expect(closed).toMatchObject({
				status: "closed",
				generation: 2,
				position: null,
				token: null,
				exit: {
					...position,
					productId,
					...token,
					slotAt,
					bookAt: slotAt + 5,
					receivedAt: slotAt + 30,
					vwap,
				},
			});
			expect(closed.exit?.vwap).toBe(closed.relay?.fast.contact?.vwap);
			expect(closed.relay?.position).toEqual(position);
			expect(s.position).toEqual(position);
			expect(Object.isFrozen(closed.exit)).toBe(true);
		},
	);
	it("rejette après clôture le résultat actif retardé, même si sa protection est plus stricte", () => {
		expect(computing.token).toEqual(token);
		const active = { ...result, publishedAt: slotAt + 6400 };
		expect(step(computing, active)).toMatchObject({
			status: "watching",
			generation: 2,
			position: active.position,
		});
		const closed = step(computing, book());
		expect(closed.status).toBe("closed");
		expect(step(closed, active)).toBe(closed);
		expect(step(closed, { ...active, position: null })).toBe(closed);
		expect(step(closed, book())).toBe(closed);
		expect(closed.relay?.revision).toBe(12);
	});
	it("conserve position et contact sans inventer de prix si la profondeur est insuffisante", () => {
		const halted = step(computing, book(slotAt, 100, "0.5"));
		expect(halted).toMatchObject({
			status: "halted",
			generation: 1,
			code: "INSUFFICIENT_DEPTH",
			position: long,
			exit: null,
			relay: { fast: { contact: { vwap: null } } },
		});
		expect(step(halted, result)).toBe(halted);
	});
	it("compte le trou explicite et le carnet invalide, puis clôture sur le seul créneau rapide", () => {
		const missed = step(computing, {
			type: "MISS",
			...token,
			productId,
			slotAt,
		});
		const gap = step(missed, { ...book(slotAt + 5000), raw: null });
		expect(gap).toMatchObject({
			status: "computing",
			code: "MISSED",
			token,
			exit: null,
			relay: { fast: { misses: 2, samples: 0 } },
		});
		const closed = step(gap, book(slotAt + 10000));
		expect(closed.status).toBe("closed");
		expect(closed.relay?.slow.contact).toBeNull();
		expect(closed.relay?.fast.contact?.misses).toBe(2);
	});
	it("renouvelle avant le créneau libre à égalité et écarte la réponse de génération précédente", () => {
		const renewed = step(computing, result);
		expect(renewed).toMatchObject({
			generation: 2,
			token: null,
			position: result.position,
			relay: { fast: { nextAt: slotAt } },
		});
		expect(step(renewed, book())).toBe(renewed);
		expect(step(renewed, result)).toBe(renewed);
		const closed = step(renewed, {
			...book(slotAt, 101),
			generation: 2,
			revision: 13,
		});
		expect(closed).toMatchObject({
			status: "closed",
			generation: 3,
			exit: { generation: 2, revision: 13, stop: 101, vwap: 100.5 },
		});
	});
	it("révoque sans sortie et ne déduit aucune clôture des trous à la publication", () => {
		const flat = step(computing, {
			...result,
			publishedAt: slotAt + 5001,
			position: null,
		});
		expect(flat).toMatchObject({
			status: "flat",
			generation: 2,
			position: null,
			exit: null,
			relay: { fast: { misses: 2 } },
		});
		expect(step(flat, book())).toBe(flat);
	});
	it("accepte les publications identiques sans effet et interdit le second calcul", () => {
		expect(step(watching, publish)).toBe(watching);
		expect(step(computing, publish)).toBe(computing);
		expect(step(computing, begin).status).toBe("failed");
		const renewed = step(computing, result);
		expect(step(renewed, begin).status).toBe("failed");
		expect(step(watching, result).status).toBe("failed");
	});
	it("refuse identité, séquence, grille, horloge ou jeton invalides, y compris un stop desserré", () => {
		for (const bad of [
			{ ...publish, position: null },
			{ ...publish, productId: "BAD" },
			{ ...publish, revision: 0 },
		])
			expect(step(init(), bad).status).toBe("failed");
		const invalid: Event[] = [
			{ ...book(), generation: 2 },
			{ ...book(), productId: "ETH-USD" },
			{ ...book(), revision: 13 },
			book(slotAt + 5000),
			{ ...book(), receivedAt: slotAt - 1 },
			{ ...book(), sentAt: NaN },
			{ ...result, token: { ...token, generation: 2 } },
			{ ...result, token: { ...token, revision: 13 } },
			{ ...result, revision: 12 },
			{ ...result, productId: "XRP-USD" },
			{ ...result, position: { ...long, stop: 99 } },
			{ ...result, position: { ...long, quantity: 1 } },
		];
		for (const event of invalid) {
			const failed = step(computing, event);
			expect(failed.status).toBe("failed");
			expect(failed.exit).toBeNull();
			expect(step(failed, result)).toBe(failed);
		}
	});
	it("préserve les veto et ne permet jamais RESET dans le même essai", () => {
		const halted = step(computing, { type: "HALT", now: slotAt });
		expect(halted.status).toBe("halted");
		for (const s of [
			halted,
			step(watching, book()),
			step(computing, { ...result, position: null }),
			step(init(), begin),
		]) {
			expect(step(s, { type: "RESET" } as unknown as Event)).toBe(s);
			expect(step(s, publish)).toBe(s);
		}
	});
});
