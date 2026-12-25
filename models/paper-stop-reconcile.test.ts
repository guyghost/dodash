import { describe, expect, it } from "vitest";
import {
	initialStopReconciliation as init,
	resolveStopReconciliation as step,
} from "./paper-stop-reconcile.js";
import { createStopReconciliationActor } from "./paper-stop-reconcile.machine.js";
import type { StopReconciliationEvent as Event } from "./paper-stop-reconcile.types.js";

// Valeurs observées sur les deux livres synthétiques et leur règlement indépendant.
const quantity = 5.183766069736804;
const exit = {
	side: "LONG",
	quantity,
	stop: 165.1895926307038,
	enteredAt: 1798027200000,
	productId: "SOL-USD",
	revision: 12,
	generation: 1,
	slotAt: 1798027500000,
	bookAt: 1798027500005,
	receivedAt: 1798027500030,
	vwap: 165,
} as const;
const broker = {
	side: "SELL",
	quantity,
	price: 165,
	fee: 0.5131928409039436,
	cash: 9994.135986128127,
	realizedPnl: -5.8640138718725,
	fees: 0.5992514572960584,
	lastTradeAt: 1798027500030,
	lastDailyPnl: -5.864013871872885,
	equity: 9994.135986128127,
} as const;
const crossing = {
	type: "RECONCILE",
	id: "crossing",
	hash12: "5f1370f933260f48fe8d6ff1a49cdde748895f8773ce02967d56772dd9fb3b5f",
	hash13: "ff88de28fca03d57ed9f670626ee474e3c389c5036a44b847bc27c76e1aa0c83",
	settledHash:
		"8eb1fc65240bf5303ac627a8b7a6639f8a3b53b1d918396dd58079e8d3ff40b4",
	exit,
	broker,
	sol12: {
		cash: 9139.327777462458,
		positionQuantity: quantity,
		averagePrice: 166.0322265625,
		realizedPnl: 0,
		fees: 0.08605861639211491,
		lastTradeAt: 1798027200000,
		lastDailyPnl: -1.7059855131847144,
		openingEquity: 10000,
		mark: 165.703125,
	},
	sol13: {
		cash: 9985.062553163229,
		positionQuantity: 0,
		averagePrice: 0,
		realizedPnl: -14.937446836771642,
		fees: 0.5938041291202135,
		lastTradeAt: 1798027500001,
		lastDailyPnl: -14.937446836771414,
		openingEquity: 10000,
		mark: 163.28125,
	},
} as const satisfies Event;
const control = {
	...crossing,
	id: "control",
	settledHash: crossing.hash13,
	broker: null,
	exit: null,
} as const;
const resume = {
	type: "RESUME",
	id: "crossing",
	revision: 14,
	closeAt: 1798027800000,
	products: ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"],
	parent: crossing.settledHash,
	snapshotHash:
		"bc4e4da725ceeaef8cee094818f57c1d81ae6d1512b900c62b5f24a0266e6437",
} as const satisfies Event;
const next = {
	...resume,
	id: "control",
	parent: control.settledHash,
	snapshotHash:
		"2697147fc22cdc768b7de9a48a966a0719fd969f70e2226df97ce6939e7c7fc2",
} as const;
const settled = step(init(), crossing);
describe("P2.1n V1 — règlement unique", () => {
	it("substitue une seule vente à +30 ms sans reprendre les frais d’entrée", () => {
		expect(settled).toMatchObject({
			status: "settled",
			revision: 13,
			exit,
			sol: {
				...crossing.sol13,
				cash: broker.cash,
				realizedPnl: broker.realizedPnl,
				fees: broker.fees,
				lastDailyPnl: broker.lastDailyPnl,
				lastTradeAt: exit.receivedAt,
			},
		});
		expect(step(init(), crossing)).toEqual(settled);
		expect(Object.isFrozen(settled.proof?.broker)).toBe(true);
		expect(Object.isFrozen(settled.exit)).toBe(true);
	});
	it("conserve à l’identique le témoin sans vente", () => {
		expect(step(init(), control)).toMatchObject({
			status: "settled",
			sol: crossing.sol13,
			settledHash: crossing.hash13,
			exit: null,
		});
		expect(step(init(), { ...control, broker }).code).toBe(
			"INVALID_SETTLEMENT",
		);
		expect(step(init(), { ...control, exit }).code).toBe("INVALID_EXIT");
	});
	it("refuse toute autre paire de livres ou poche source", () => {
		for (const change of [
			{ hash12: crossing.hash13 },
			{ hash13: crossing.hash12 },
			{ settledHash: crossing.hash13 },
			{ sol12: null },
			{ sol12: { ...crossing.sol12, positionQuantity: -quantity } },
			{ sol13: { ...crossing.sol13, mark: 166 } },
			{ sol13: { ...crossing.sol13, lastTradeAt: exit.receivedAt } },
		])
			expect(step(init(), { ...crossing, ...change } as Event).code).toBe(
				"INVALID_SNAPSHOT",
			);
	});
	it("impose identité, profondeur totale, temps et génération exacts", () => {
		for (const change of [
			{ side: "SHORT" },
			{ productId: "ETH-USD" },
			{ enteredAt: exit.enteredAt + 1 },
			{ generation: 2 },
			{ revision: 13 },
			{ quantity: quantity / 2 },
			{ stop: 165 },
			{ slotAt: 0 },
			{ bookAt: exit.slotAt },
			{ receivedAt: exit.slotAt + 1 },
			{ vwap: null },
			{ vwap: 164 },
			{ depth: 1 },
		])
			expect(
				step(init(), { ...crossing, exit: { ...exit, ...change } } as Event)
					.code,
			).toBe("INVALID_EXIT");
		expect(step(init(), { ...crossing, exit: null }).code).toBe("INVALID_EXIT");
	});
	it("refuse glissement, double débit, cumul du témoin et règlement incomplet", () => {
		for (const change of [
			{ side: "BUY" },
			{ quantity: quantity - 1e-12 },
			{ price: 164.99 },
			{ fee: 0 },
			{ fees: broker.fees + crossing.sol12.fees },
			{ realizedPnl: broker.realizedPnl - crossing.sol12.fees },
			{ cash: broker.cash + crossing.sol13.realizedPnl },
			{ equity: 0 },
			{ lastDailyPnl: NaN },
			{ lastTradeAt: crossing.sol13.lastTradeAt },
		])
			expect(
				step(init(), { ...crossing, broker: { ...broker, ...change } } as Event)
					.code,
			).toBe("INVALID_SETTLEMENT");
		expect(step(init(), { ...crossing, broker: null }).code).toBe(
			"INVALID_SETTLEMENT",
		);
	});
	it("tolère uniquement un écart monétaire absolu de 1e-9 USD, sans arrondir", () => {
		const cash = broker.cash + 5e-10;
		expect(
			step(init(), { ...crossing, broker: { ...broker, cash } }).sol?.cash,
		).toBe(cash);
		expect(
			step(init(), {
				...crossing,
				broker: { ...broker, cash: broker.cash + 2e-9 },
			}).status,
		).toBe("failed");
	});
	it("signale doublon et conflit sans remplacer la preuve et sans repayer", () => {
		const duplicate = step(settled, structuredClone(crossing));
		expect(duplicate).toEqual({ ...settled, code: "DUPLICATE" });
		const conflict = step(duplicate, {
			...crossing,
			broker: { ...broker, fee: broker.fee + 1e-12 },
		});
		expect(conflict).toEqual({ ...settled, code: "CONFLICT" });
		expect(step(conflict, resume)).toEqual(step(settled, resume));
	});
	it("exige le parent, le condensat de branche et les quatre produits à la grille suivante", () => {
		expect(step(init(), resume).code).toBe("INVALID_SEQUENCE");
		for (const change of [
			{ id: "control" },
			{ parent: control.settledHash },
			{ snapshotHash: next.snapshotHash },
			{ snapshotHash: resume.parent },
			{ revision: 15 },
			{ closeAt: resume.closeAt + 1 },
			{ products: resume.products.slice(0, 3) },
			{ products: [...resume.products].reverse() },
		])
			expect(step(settled, { ...resume, ...change } as Event).code).toBe(
				"INVALID_RESUME",
			);
		expect(
			step(step(init(), control), {
				...next,
				snapshotHash: resume.snapshotHash,
			}).status,
		).toBe("failed");
	});
	it("revérifie les montants persistés et la preuve avant reprise", () => {
		expect(step({ ...settled, sol: control.sol13 }, resume).code).toBe(
			"INVALID_SETTLEMENT",
		);
		expect(
			step({ ...settled, proof: { ...crossing, broker: null } }, resume).code,
		).toBe("INVALID_SETTLEMENT");
	});
	for (const [proof, advance] of [
		[crossing, resume],
		[control, next],
	] as const)
		it(`rejoue ${proof.id} à l’identique dans l’acteur et stabilise 14`, () => {
			const actor = createStopReconciliationActor().start();
			let state = init();
			for (const e of [
				proof,
				proof,
				advance,
				proof,
				advance,
				{ type: "HALT" },
			] as const) {
				state = step(state, e);
				actor.send(e);
				expect(actor.getSnapshot().context.control).toEqual(state);
				expect(actor.getSnapshot().value).toBe(state.status);
			}
			expect(state).toMatchObject({
				status: "ended",
				revision: 14,
				snapshotHash: advance.snapshotHash,
			});
			actor.stop();
		});
	it("maintient les veto HALT et FAIL avant et après règlement", () => {
		for (const start of [init(), settled])
			for (const type of ["HALT", "FAIL"] as const) {
				const end = step(start, { type });
				expect(end.status).toBe(type === "HALT" ? "halted" : "failed");
				expect(step(end, crossing)).toBe(end);
				expect(step(end, resume)).toBe(end);
			}
	});
});
