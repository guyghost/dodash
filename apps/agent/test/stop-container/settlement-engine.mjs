import { isDeepStrictEqual as same } from "node:util";
import { ABC_PROTOCOL, createStopSettlementActor } from "@dodash/models";
import { portfolioProof } from "./portfolio-step.mjs";
import { sellProtectedLong } from "./reconcile-settlement.mjs";
import { checkSettlementRisk, passiveEvidence } from "./settlement-risk.mjs";
import { expectedPortfolioState } from "./settlement-source.mjs";

export const settlementIds = Object.freeze([
	"control",
	"eth",
	"xrp",
	"both",
	"shallow",
]);
function check(ok) {
	if (!ok) throw Error("INVALID_SETTLEMENT_RECORD");
}
function balances(book) {
	return ABC_PROTOCOL.products.map((productId) => {
		const p = book.pockets[productId];
		return {
			productId,
			...p.portfolio,
			enteredAt: p.enteredAt,
			stop: p.protection?.stopLossPrice ?? null,
			mark: p.previousMark.price,
			realizedPnl: p.realizedPnl,
			fees: p.fees,
			lastTradeAt: p.lastTradeAt,
			openingEquity: p.dailyRiskWindow.openingEquity,
			equity: book.equity[productId],
			dailyPnl: p.lastDailyPnl,
			exposure: book.exposure[productId],
		};
	});
}
function passiveCases(book, exits) {
	// Counterfactual parents never enter the P2.1p books. No blocked variant can issue a sale.
	const cases = {};
	for (const [variant, decision] of Object.entries({
		PRIOR_STOP: "CANCEL",
		RETAINED: "RETAIN",
		AMBIGUOUS: "BLOCK",
		FILLED: "BLOCK",
		EXPIRED: "BLOCK",
	})) {
		const proof = passiveEvidence(variant, book, exits);
		check(proof.decision === decision && proof.reserved !== null);
		if (decision === "BLOCK") {
			check(!proof.intent && proof.reserved > 0);
			check(!checkSettlementRisk(balances(book), true).under);
		}
		cases[variant] = proof;
	}
	return cases;
}
function close(before, book, exit) {
	const id = exit.productId;
	const original = before.pockets[id];
	const p = book.pockets[id];
	check(
		!original.pending &&
			!p.pending &&
			same(original.portfolio, p.portfolio) &&
			same(original.protection, p.protection),
	);
	const sale = sellProtectedLong(original, exit, "P21Q");
	p.portfolio = { cash: sale.cash, positionQuantity: 0, averagePrice: 0 };
	p.lastTradeAt = sale.lastTradeAt;
	p.realizedPnl = sale.realizedPnl;
	p.fees = sale.fees;
	p.lastDailyPnl = sale.lastDailyPnl;
	p.enteredAt = null;
	p.protection = null;
	book.equity[id] = sale.equity;
	book.exposure[id] = 0;
	return {
		productId: id,
		side: sale.side,
		quantity: sale.quantity,
		price: sale.price,
		fee: sale.fee,
		executedAt: sale.lastTradeAt,
	};
}
export function buildSettlementRecord({ raw15, raw16, scenarios }, id) {
	check(settlementIds.includes(id));
	const hash15 = portfolioProof(raw15, 15).hash,
		hash16 = portfolioProof(raw16, 16).hash;
	const projection = scenarios[id];
	check(same(projection, expectedPortfolioState(id, raw15, raw16)));
	const source = JSON.parse(raw15).book,
		market = JSON.parse(raw16);
	const { book } = market;
	check(same(balances(source), balances(book)));
	const actor = createStopSettlementActor().start(),
		events = [];
	function transition(event, status) {
		actor.send(event);
		const current = actor.getSnapshot();
		check(
			current.status !== "error" && current.context.control.status === status,
		);
		events.push(event);
		return current.context.control;
	}
	try {
		const { exits } = projection;
		const prepared = transition(
			{ type: "PREPARE", id, hash15, hash16, source: balances(source), exits },
			"prepared",
		);
		const passive = id === "both" ? passiveCases(source, prepared.exits) : null;
		const fills = prepared.exits.map((exit) => close(source, book, exit));
		const settled = transition(
			{ type: "SETTLE", balances: balances(book), fills },
			"settled",
		);
		const blocked = projection.status === "halted";
		const risk = checkSettlementRisk(settled.balances, blocked);
		if (passive)
			passive.RETAINED.risk = checkSettlementRisk(
				settled.balances,
				false,
				passive.RETAINED.reserved,
			);
		const state = transition(
			{ type: "CHECK_RISK", risk },
			blocked ? "halted" : "ended",
		);
		const snapshot = JSON.stringify(market);
		if (id === "control") check(snapshot === raw16);
		return { id, raw15, raw16, snapshot, events, state, passive, projection };
	} finally {
		actor.stop();
	}
}
// All broker, passive and risk functions above are deterministic paper simulations.
// A read verifies the exact snapshot and evidence, without appending any execution.
export function validateSettlementRecord(record) {
	const { id, raw15, raw16, projection } = record;
	const canonical = buildSettlementRecord(
		{ raw15, raw16, scenarios: { [id]: projection } },
		id,
	);
	check(same(record, canonical));
}
