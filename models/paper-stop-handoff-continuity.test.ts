import { describe, expect, it } from "vitest";
import {
	initialPaperStopContinuity as init,
	resolveDayStopContinuity as legacy,
	nextPaperStopContinuitySlot as next,
	type PaperStopContinuityPosition as Position,
	resolveHandoffStopContinuity as step,
} from "./paper-stop-continuity.js";
import { STOP_DAY } from "./paper-stop-day.js";

const productId = "SOL-USD";
const { firstClose, intervalMs, endAt } = STOP_DAY;
const long = {
	side: "LONG",
	quantity: 2,
	enteredAt: firstClose,
	stop: 98,
} as const;
const first = firstClose + 65000,
	boundary = firstClose + intervalMs + 60000;
function publish(revision: number, position: Position | null = long) {
	const closeAt = firstClose + (revision - 1) * intervalMs;
	return {
		type: "PUBLISH" as const,
		productId,
		revision,
		closeAt,
		publishedAt: closeAt + 60001,
		position,
	};
}
function book(slotAt: number, revision = 1, bid = 100, size = "3") {
	const level = (price: number) => ({ px: String(price), sz: size, n: 1 });
	return {
		type: "BOOK" as const,
		productId,
		revision,
		slotAt,
		sentAt: slotAt + 5,
		receivedAt: slotAt + 75,
		raw: {
			coin: "SOL",
			time: slotAt + 10,
			levels: [[level(bid)], [level(bid + 1)]],
		},
	};
}
const miss = (slotAt: number, revision = 1) => ({
	type: "MISS" as const,
	productId,
	revision,
	slotAt,
});
const opening = (p: Position = long) => step(init(productId), publish(1, p));
function served(until = boundary, p: Position = long) {
	let state = opening(p);
	for (let slotAt = first; slotAt < until; slotAt += 5000)
		state = step(state, book(slotAt));
	return state;
}

describe("P2.1f V1 — arbitrage du relais au départ programmé", () => {
	it.each(["LONG", "SHORT"] as const)(
		"renouvelle %s une seule fois pour les deux cadences, au nouveau stop",
		(side) => {
			const p = { ...long, side, stop: side === "LONG" ? 98 : 103 };
			const old = served(boundary, p);
			expect(next(old)).toBe(boundary);
			expect(step(old, book(boundary)).code).toBe("INVALID_TIME");
			expect(step(old, miss(boundary)).code).toBe("INVALID_TIME");
			const stop = side === "LONG" ? 100 : 101;
			const publication = publish(2, { ...p, stop });
			const renewed = step(old, publication);
			expect(step(renewed, publication)).toBe(renewed);
			expect(renewed).toMatchObject({
				fast: { samples: 59, misses: 0, nextAt: boundary },
				slow: { samples: 19, misses: 0, nextAt: boundary },
			});
			const hit = step(renewed, book(boundary, 2));
			for (const track of [hit.fast, hit.slow])
				expect(track.contact).toMatchObject({
					requestAt: boundary,
					receivedAt: boundary + 75,
					bookAt: boundary + 10,
					revision: 2,
					stop,
					misses: 0,
					vwap: stop,
				});
			expect(next(hit)).toBeNull();
			expect(step(hit, book(boundary, 2)).status).toBe("failed");
		},
	);
	it("annule une révocation sans trou supplémentaire, conserve les vrais manques et ne transfère rien à une nouvelle entrée", () => {
		const revoked = step(served(), publish(2, null));
		expect(revoked).toMatchObject({
			status: "flat",
			fast: { misses: 0, nextAt: null },
			slow: { misses: 0, nextAt: null },
		});
		expect(step(revoked, book(boundary, 2)).status).toBe("failed");
		const skipped = step(opening(), publish(2, null));
		expect(skipped).toMatchObject({
			fast: { misses: 59 },
			slow: { misses: 19 },
		});
		const third = publish(3, {
			...long,
			enteredAt: firstClose + 2 * intervalMs,
		});
		expect(step(skipped, third)).toMatchObject({
			fast: { misses: 0, nextAt: third.closeAt + 65000 },
			slow: { misses: 0, nextAt: third.closeAt + 75000 },
		});
	});
	it("garde le premier contact rapide et ne transfère que la cadence lente restante", () => {
		const before = step(opening(), book(first, 1, 97));
		const contact = before.fast.contact;
		const renewed = step(before, publish(2, { ...long, stop: 100 }));
		expect(renewed.fast.contact).toBe(contact);
		expect(next(renewed)).toBe(boundary);
		const hit = step(renewed, book(boundary, 2, 99, "1"));
		expect(hit.fast.contact).toBe(contact);
		expect(hit.slow.contact).toMatchObject({
			revision: 2,
			stop: 100,
			vwap: null,
			misses: 19,
		});
	});
	it("refuse une trame réétiquetée et date le MISS transféré du départ, jamais avant publication", () => {
		const s = step(served(), publish(2, { ...long, stop: 100 }));
		const frame = book(boundary, 2);
		for (const event of [
			miss(boundary, 2),
			{ ...frame, raw: { ...frame.raw, time: boundary } },
		]) {
			const result = step(s, event);
			expect(result).toMatchObject({
				fast: { misses: 1, contact: null },
				slow: { misses: 1, contact: null },
			});
			expect(result.lastAt).toBe(
				event.type === "MISS" ? boundary + 5 : boundary + 75,
			);
			expect(next(result)).toBe(boundary + 5000);
		}
		const equal = step(s, {
			...frame,
			raw: { ...frame.raw, time: boundary + 1 },
		});
		expect(equal.fast.contact?.bookAt).toBe(boundary + 1);
	});
	it.each([0, 1, 5, 6])(
		"saute les départs strictement dépassés à réception +%i ms après le créneau suivant",
		(offset) => {
			const s = step(opening(), {
				...book(first),
				receivedAt: first + 5000 + offset,
			});
			expect(s.fast.misses).toBe(offset > 5 ? 2 : 1);
			expect(next(s)).toBe(first + (offset > 5 ? 10000 : 5000));
			const consumed = step(s, miss(next(s)!));
			expect(consumed.status).toBe("watching");
			expect(consumed.lastAt).toBe(next(s)! + 5);
		},
	);
	it.each([1, 2])(
		"écarte la réponse en vol à +%i ms sans sacrifier le prochain départ",
		(offset) => {
			const slotAt = boundary - 5000;
			const s = step(served(slotAt), {
				...book(slotAt, 1, 97),
				receivedAt: boundary + offset,
			});
			expect(s).toMatchObject({
				lastAt: boundary + 1,
				fast: { misses: 1, contact: null, nextAt: boundary },
				slow: { misses: 0, nextAt: boundary },
			});
			const renewed = step(s, publish(2));
			expect(next(renewed)).toBe(boundary);
			expect(step(renewed, book(boundary, 2, 97)).fast.contact).toMatchObject({
				misses: 1,
				revision: 2,
			});
		},
	);
	it("refuse horaires, identité, grille et stop invalides, sans assouplir les veto", () => {
		const s = opening();
		const frame = book(first);
		for (const event of [
			book(first, 2),
			book(first + 5000),
			{ ...frame, sentAt: first + 4 },
			{ ...frame, sentAt: first + 6 },
			{ ...frame, receivedAt: first + 4 },
			{ ...frame, productId: "ETH-USD" },
			{ ...frame, raw: { ...frame.raw, coin: "ETH" } },
			publish(2, { ...long, quantity: 3 }),
			publish(2, { ...long, stop: 97 }),
			{ ...publish(2), publishedAt: boundary + 5 },
		]) {
			const bad = step(s, event);
			expect(bad.status).toBe("failed");
			expect(step(bad, frame)).toBe(bad);
			expect(step(bad, { type: "RESET" })).toEqual(init(productId));
		}
		const stopped = step(s, { type: "HALT" });
		expect(step(stopped, frame)).toBe(stopped);
		expect(step(init(productId), publish(2)).status).toBe("failed");
	});
	it("conserve les trous de P2.1e et borne les deux chemins à minuit exclusif", () => {
		const old = legacy(opening(), publish(2));
		expect(old).toMatchObject({
			fast: { misses: 60, nextAt: boundary + 5000 },
			slow: { misses: 20, nextAt: boundary + 15000 },
		});
		let state = opening();
		for (let i = 2; i <= 288; i++) state = step(state, publish(i));
		expect(state).toMatchObject({
			revision: 288,
			endAt,
			fast: { misses: 287 * 60 - 13, nextAt: null },
			slow: { misses: 287 * 20 - 5, nextAt: null },
		});
		expect(step(state, book(endAt, 288)).status).toBe("failed");
		expect(step(state, publish(289)).status).toBe("failed");
	});
});
