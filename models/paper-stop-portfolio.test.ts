import { describe, expect, it } from "vitest";
import {
	begin,
	eth,
	frame,
	publish,
	result,
	slotAt,
	xrp,
} from "./paper-stop-portfolio.fixture.js";
import {
	initialStopPortfolio as init,
	resolveStopPortfolio as step,
} from "./paper-stop-portfolio.js";
import type {
	StopPortfolioBook as Book,
	StopPortfolioEvent as Event,
} from "./paper-stop-portfolio.types.js";

const watching = step(init(), publish),
	s = step(watching, begin);
function changed(b: Book, i: number, fields: object) {
	return {
		...b,
		pockets: b.pockets.map((p, j) => (j === i ? { ...p, ...fields } : p)),
	};
}
const miss = {
	type: "MISS",
	revision: 15,
	generation: 1,
	slotAt,
	productId: eth,
} as const;
describe("P2.1p V1 — publication atomique et protections indépendantes", () => {
	it("isole deux positions signées sur quatre poches synchrones et copie les preuves", () => {
		expect(Object.keys(s.locals)).toEqual([eth, xrp]);
		expect(s.locals[eth]?.position).toMatchObject({
			side: "LONG",
			quantity: 2,
		});
		expect(s.locals[xrp]?.position).toMatchObject({
			side: "SHORT",
			quantity: 3,
		});
		expect(s.token).toEqual(result.token);
		expect(s.book).not.toBe(publish.book);
		expect(Object.isFrozen(s.book?.pockets[1]?.protection)).toBe(true);
	});
	it("refuse horloges, identités, quantités, réservations, protections orphelines et poche unique", () => {
		const b = publish.book,
			p = b.pockets[1]!.protection!;
		for (const book of [
			{ ...b, hash: "invalid" },
			{ ...b, pockets: b.pockets.slice(1) },
			changed(b, 0, { productId: xrp }),
			changed(b, 0, { pending: true }),
			changed(b, 0, { protection: p }),
			changed(b, 1, { pending: true }),
			changed(b, 1, { positionQuantity: 0, enteredAt: null, protection: null }),
			changed(b, 1, { closeAt: b.closeAt + 1 }),
			changed(b, 1, { revision: 14 }),
			changed(b, 1, { enteredAt: null }),
			changed(b, 1, { protection: null }),
			changed(b, 1, { positionQuantity: -2 }),
			...[
				{ stop: 0 },
				{ stop: Infinity },
				{ quantity: 3 },
				{ enteredAt: slotAt },
				{ productId: xrp },
			].map((fields) => changed(b, 1, { protection: { ...p, ...fields } })),
		])
			expect(step(init(), { ...publish, book }).code).toBe("INVALID_BOOK");
	});
	it("accepte en bloc le témoin sans franchissement, même si les réponses arrivent en ordre inverse", () => {
		const quiet = step(step(s, frame(eth, false)), frame(xrp, false));
		const end = step(quiet, result);
		expect(end.status).toBe("accepted");
		expect(end.book).toEqual(result.book);
		expect(end.exits).toEqual([]);
		for (const id of [eth, xrp])
			expect(end.locals[id]?.relay?.revision).toBe(16);
		expect(step(end, frame(eth))).toBe(end);
	});
	for (const [a, b, price] of [
		[eth, xrp, 100],
		[xrp, eth, 10],
	] as const)
		it(`ferme ${a} à égalité sans toucher ${b} ni republier le résultat tardif`, () => {
			const first = step(s, frame(a));
			expect(first).toMatchObject({
				status: "computing",
				generation: 2,
				token: null,
				exits: [{ productId: a, vwap: price }],
			});
			expect(first.locals[b]).toBe(s.locals[b]);
			expect(first.locals[b]?.token).toEqual({ revision: 15, generation: 1 });
			expect(first.locals[a]?.position).toBeNull();
			expect(step(first, frame(a))).toBe(first);
			expect(step(first, frame(a, false, 10, slotAt + 5000))).toBe(first);
			const observed = step(first, frame(b, false));
			const end = step(observed, result);
			expect(end.status).toBe("reconcileRequired");
			expect(end.locals).toBe(observed.locals);
			expect(end.book).toBe(s.book);
			expect(end.locals[b]?.position).not.toBeNull();
			expect(step(end, result)).toBe(end);
		});
	it("conserve les deux sorties du même créneau dans les deux ordres", () => {
		const one = step(step(step(s, frame(eth)), frame(xrp)), result),
			two = step(step(step(s, frame(xrp)), frame(eth)), result);
		expect(one.status).toBe("reconcileRequired");
		expect(two.status).toBe(one.status);
		expect(one.locals).toEqual(two.locals);
		expect(one.exits).toHaveLength(2);
		expect([...one.exits].reverse()).toEqual(two.exits);
	});
	it("suspend le relais sans profondeur et conserve le contact et la vente voisine", () => {
		for (const order of [
			[frame(eth, true, 1), frame(xrp)],
			[frame(xrp), frame(eth, true, 1)],
		]) {
			const blocked = order.reduce(step, s);
			expect(blocked.token).toBeNull();
			expect(blocked.locals[eth]?.position).toEqual(s.locals[eth]?.position);
			expect(blocked.locals[eth]?.relay?.fast.contact?.vwap).toBeNull();
			const end = step(blocked, result);
			expect(end).toMatchObject({
				status: "halted",
				code: "INSUFFICIENT_DEPTH",
				exits: [{ productId: xrp }],
			});
			expect(end.exits).toHaveLength(1);
			expect(end.book).toBe(s.book);
		}
	});
	it("compte le trou sans consommer le créneau voisin ni empêcher le contact suivant", () => {
		const gap = step(s, miss);
		expect(gap.locals[eth]?.relay?.fast).toMatchObject({
			misses: 1,
			samples: 0,
			nextAt: slotAt + 5000,
		});
		expect(gap.locals[xrp]).toBe(s.locals[xrp]);
		expect(step(gap, miss)).toBe(gap);
		const after = step(gap, frame(eth, true, 10, slotAt + 5000));
		expect(after.exits).toHaveLength(1);
		expect(after.locals[eth]?.relay?.fast.contact?.misses).toBe(1);
	});
	it("déduplique sans masquer une collision de contenu sur un créneau vivant", () => {
		expect(step(s, structuredClone(publish))).toBe(s);
		expect(step(s, begin)).toBe(s);
		const safe = frame(eth, false);
		const after = step(s, safe);
		expect(step(after, structuredClone(safe))).toBe(after);
		expect(step(after, miss).status).toBe("failed");
		expect(step(after, frame(eth)).status).toBe("failed");
	});
	it("refuse produits étrangers, mauvais carnets, créneaux sautés et jetons locaux périmés", () => {
		for (const event of [
			frame("SOL-USD"),
			frame("DOGE-USD"),
			{ ...frame(eth), raw: frame(xrp).raw },
			frame(eth, true, 10, slotAt + 5000),
			{ ...miss, revision: 16 },
			{ ...miss, generation: 2 },
		])
			expect(step(s, event).status).toBe("failed");
	});
	it("contrôle le livre entier et le jeton initial même après révocation", () => {
		const b = result.book;
		for (const start of [
			s,
			step(s, frame(eth)),
			step(s, frame(eth, true, 1)),
		]) {
			for (const fields of [
				{ trialId: "other" },
				{ hash: b.hash },
				{ generation: 2 },
				{ revision: 16 },
			])
				expect(
					step(start, { ...result, token: { ...result.token, ...fields } })
						.code,
				).toBe("INVALID_TOKEN");
			expect(step(start, { ...result, parent: b.hash }).code).toBe(
				"INVALID_TOKEN",
			);
			for (const book of [
				{ ...b, hash: publish.book.hash },
				{ ...b, pockets: b.pockets.slice(0, 3) },
				changed(b, 1, { pending: 0 }),
				changed(b, 0, { revision: 15 }),
				changed(b, 2, { closeAt: slotAt + 1 }),
				changed(b, 1, {
					protection: { ...b.pockets[1]?.protection, stop: 99 },
				}),
			]) {
				const end = step(start, { ...result, book });
				expect(end.status).toBe("failed");
				expect(end.exits).toBe(start.exits);
				expect(end.book).toBe(start.book);
			}
		}
	});
	it("aucune livraison avant réservation, après veto ou à horloge régressive", () => {
		for (const bad of [
			step(init(), begin),
			step(watching, result),
			step(watching, miss),
			step(watching, { ...begin, now: slotAt - 2 }),
			step(step(s, frame(eth)), { ...result, publishedAt: slotAt }),
			step(s, { type: "RESET" } as unknown as Event),
		]) {
			expect(bad.status).toBe("failed");
			expect(step(bad, publish)).toBe(bad);
		}
		const halt = step(s, { type: "HALT", now: slotAt });
		expect(halt.status).toBe("halted");
		expect(step(halt, result)).toBe(halt);
	});
});
