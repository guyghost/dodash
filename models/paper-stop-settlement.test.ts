import { describe, expect, it } from "vitest";
import { settlementEvents } from "./paper-stop-settlement.fixture.js";
import {
	initialStopSettlement as init,
	resolveStopSettlement as step,
} from "./paper-stop-settlement.js";
import type { StopSettlementEvent as Event } from "./paper-stop-settlement.types.js";

const [prepare, sell, check] = settlementEvents("both");
const ready = step(init(), prepare),
	paid = step(ready, sell);
const [btc, eth, sol, xrp] = sell.balances;
const [e, x] = prepare.exits,
	[f, g] = sell.fills;
describe("P2.1q V1 — sorties prouvées et bilan consolidé", () => {
	it("règle la double sortie dans les deux ordres, sans second débit des frais d’entrée", () => {
		const reversed = step(
			step(init(), {
				...prepare,
				source: [...prepare.source].reverse(),
				exits: [...prepare.exits].reverse(),
			}),
			{
				...sell,
				balances: [...sell.balances].reverse(),
				fills: [...sell.fills].reverse(),
			},
		);
		expect(reversed).toEqual(paid);
		expect(paid.status).toBe("settled");
		expect(paid.totals).toEqual({
			cash: 39981.704622289944,
			equity: 39981.704622289944,
			fees: 1.6106269269758595,
			realizedPnl: -18.2953777100583,
			dailyPnl: -18.295377710059256,
			exposure: 0,
		});
		expect(paid.balances[2]).toEqual(prepare.source[2]);
		expect(Object.isFrozen(paid.balances[1])).toBe(true);
		expect(ready.exits[0]).not.toBe(e);
	});
	it("préserve exactement le témoin et interdit le transfert entre branches", () => {
		const [p, t] = settlementEvents("control");
		expect(step(step(init(), p), t).balances).toEqual(p.source);
		expect(step(step(init(), p), sell).code).toBe("INVALID_FILL");
		for (const id of ["control", "xrp", "eth", "shallow"] as const)
			expect(step(init(), { ...prepare, id }).code).toBe("INVALID_EXIT");
	});
	it("rejette livres étrangers, soldes incomplets, quantité signée et inversion du témoin SOL", () => {
		const [a, b, c, d] = prepare.source;
		for (const patch of [
			{ hash15: prepare.hash16 },
			{ hash16: prepare.hash15 },
			{ id: "invalid" },
			{ source: [a, b, c] },
			{ source: [a, b, b, d] },
			{ source: [a, { ...b, positionQuantity: -b.positionQuantity }, c, d] },
			{ source: [a, b, { ...c, realizedPnl: 0 }, d] },
			{ source: [a, b, c, { ...d, stop: null }] },
		])
			expect(step(init(), { ...prepare, ...patch } as Event).code).toBe(
				"INVALID_SOURCE",
			);
	});
	it("contrôle identité, profondeur totale, prix et temps des sorties enregistrées", () => {
		for (const patch of [
			{ side: "SHORT" },
			{ productId: "XRP-USD" },
			{ revision: 16 },
			{ generation: 2 },
			{ quantity: 0.1 },
			{ stop: 100 },
			{ enteredAt: 0 },
			{ slotAt: 0 },
			{ bookAt: 0 },
			{ receivedAt: 1798028400040 },
			{ vwap: null },
			{ vwap: 2368.9 },
		])
			expect(
				step(init(), { ...prepare, exits: [{ ...e!, ...patch }, x!] } as Event)
					.code,
			).toBe("INVALID_EXIT");
		for (const exits of [[], [e!], [e!, e!]])
			expect(step(init(), { ...prepare, exits }).code).toBe("INVALID_EXIT");
	});
	it("exige une vente immédiate au VWAP et une commission par sortie", () => {
		for (const patch of [
			{ side: "BUY" },
			{ quantity: 0.2 },
			{ price: 2369.01 },
			{ fee: 0 },
			{ fee: Infinity },
			{ executedAt: 1798028400001 },
			{ productId: "BTC-USD" },
		])
			expect(
				step(ready, { ...sell, fills: [{ ...f!, ...patch }, g!] } as Event)
					.code,
			).toBe("INVALID_FILL");
		for (const fills of [[], [f!], [f!, f!]])
			expect(step(ready, { ...sell, fills }).code).toBe("INVALID_FILL");
	});
	it("refuse une poche absente, modifiée ou compensée par une autre", () => {
		for (const patch of [
			{ cash: eth.cash - 1 },
			{ equity: 0 },
			{ realizedPnl: eth.realizedPnl - prepare.source[1].fees },
			{ fees: 0 },
			{ dailyPnl: NaN },
			{ exposure: 1e-12 },
			{ stop: 1 },
			{ enteredAt: 0 },
			{ lastTradeAt: 1798028400040 },
			{ positionQuantity: 0.00001 },
			{ averagePrice: 1 },
			{ mark: 1 },
			{ openingEquity: 0 },
		])
			expect(
				step(ready, {
					...sell,
					balances: [btc, { ...eth, ...patch }, sol, xrp],
				}).code,
			).toBe("INVALID_BALANCE");
		for (const balances of [
			[btc, eth, sol],
			[btc, eth, sol, sol],
			[
				btc,
				{ ...eth, cash: eth.cash + 1 },
				sol,
				{ ...xrp, cash: xrp.cash - 1 },
			],
			[btc, eth, { ...sol, fees: 0 }, xrp],
		])
			expect(step(ready, { ...sell, balances }).code).toBe("INVALID_BALANCE");
	});
	it("ne stocke aucun arrondi et borne la tolérance absolue", () => {
		const probe = (cash: number) =>
			step(ready, { ...sell, balances: [btc, { ...eth, cash }, sol, xrp] });
		const shifted = eth.cash + 5e-10;
		expect(probe(shifted).balances[1]?.cash).toBe(shifted);
		expect(probe(eth.cash + 2e-9).code).toBe("INVALID_BALANCE");
	});
	it("bloque toute augmentation mais conserve XRP vendu et ETH protégé si profondeur insuffisante", () => {
		const [a, b, c] = settlementEvents("shallow");
		const settled = step(step(init(), a), b);
		const end = step(settled, c);
		expect(end).toMatchObject({
			status: "halted",
			code: "INSUFFICIENT_DEPTH",
			fills: [{ productId: "XRP-USD" }],
			risk: { under: false, over: false, loss: false },
		});
		expect(end.balances[1]).toEqual(prepare.source[1]);
		expect(end.totals?.exposure).toBe(727.3053305006463);
		expect(step(settled, { ...c, risk: { ...c.risk, under: true } }).code).toBe(
			"INVALID_RISK",
		);
	});
	it("distingue une sonde refusée d’une preuve de risque incohérente", () => {
		expect(step(paid, check).status).toBe("ended");
		for (const patch of [
			{ under: false },
			{ over: true },
			{ loss: true },
			{ dailyPnl: 0 },
			{ exposure: 1 },
		])
			expect(
				step(paid, { ...check, risk: { ...check.risk, ...patch } }).code,
			).toBe("INVALID_RISK");
	});
	it("refuse les séquences incomplètes, la répétition et la reprise corrompue", () => {
		for (const bad of [
			step(init(), sell),
			step(ready, check),
			step(paid, sell),
			step({ ...ready, source: [] }, sell),
			step({ ...paid, fills: [] }, check),
			step({ ...paid, totals: { ...paid.totals!, fees: 0 } }, check),
		]) {
			expect(bad.status).toBe("failed");
			expect(step(bad, prepare)).toBe(bad);
		}
	});
	it("maintient les terminaux à chaque étape sans effacer les sorties", () => {
		for (const s of [init(), ready, paid])
			for (const type of ["FAIL", "HALT"] as const) {
				const end = step(s, { type });
				expect(end.status).toBe(type === "FAIL" ? "failed" : "halted");
				expect(end.fills).toBe(s.fills);
				expect(step(end, prepare)).toBe(end);
			}
	});
});
