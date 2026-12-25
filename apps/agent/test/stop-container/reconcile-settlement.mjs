import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { createOrderIntent } from "@dodash/domain";
import {
	initialStopInterlock,
	initialStopReconciliation,
	interlockTrialEvents,
	resolveDailyRiskWindow,
	resolveStopInterlock,
	resolveStopReconciliation,
	STOP_RESTORE_SNAPSHOTS,
} from "@dodash/models";
import { executePaperOrder } from "@dodash/paper-execution";

const sol = "SOL-USD";
export const snapshotDigest = (raw) =>
	createHash("sha256").update(raw).digest("hex");
function check(condition) {
	if (!condition) throw Error("INVALID_SETTLEMENT");
}
function read(raw, revision) {
	const ref = STOP_RESTORE_SNAPSHOTS[revision];
	check(
		typeof raw === "string" &&
			Buffer.byteLength(raw) === ref.snapshotBytes &&
			snapshotDigest(raw) === ref.snapshotHash,
	);
	const data = JSON.parse(raw);
	const { book } = data;
	check(
		book.arm === "C" &&
			book.revision === revision &&
			Object.keys(book.pockets).length === 4,
	);
	for (const id of ["BTC-USD", "ETH-USD", sol, "XRP-USD"]) {
		const p = book.pockets[id];
		check(
			p.productId === id &&
				p.revision === revision &&
				p.closeAt === book.closeAt &&
				p.pending === null,
		);
		if (id !== sol)
			check(
				p.portfolio.cash === 10000 &&
					book.equity[id] === 10000 &&
					book.exposure[id] === 0 &&
					p.portfolio.positionQuantity === 0 &&
					p.realizedPnl === 0 &&
					p.lastDailyPnl === 0 &&
					p.fees === 0 &&
					p.lastTradeAt === null,
			);
	}
	return data;
}
function amounts(p) {
	const { realizedPnl, fees, lastTradeAt, lastDailyPnl } = p;
	return {
		...p.portfolio,
		realizedPnl,
		fees,
		lastTradeAt,
		lastDailyPnl,
		openingEquity: p.dailyRiskWindow.openingEquity,
		mark: p.previousMark.price,
	};
}
export function sellProtectedLong(p, exit, protocol) {
	const productId = p.productId;
	check(
		exit.productId === productId &&
			(protocol === "P21N"
				? productId === sol
				: protocol === "P21Q" && ["ETH-USD", "XRP-USD"].includes(productId)) &&
			exit.side === "LONG" &&
			exit.quantity === p.portfolio.positionQuantity &&
			exit.enteredAt === p.enteredAt &&
			exit.stop === p.protection.stopLossPrice,
	);
	const key = `${protocol}-${productId}-${exit.enteredAt}`;
	const intent = createOrderIntent({
		clientOrderId: key,
		decisionId: key,
		productId,
		strategyIds: [`${protocol}-STOP`],
		side: "SELL",
		quantity: exit.quantity,
		type: "MARKET",
		limitPrice: null,
	});
	check(intent.ok);
	// The observed depth already determines the execution price. Entry fee is in cost basis.
	const result = executePaperOrder(
		p.portfolio,
		intent.value,
		exit.vwap,
		exit.receivedAt,
		{ feeBps: 6, slippageBps: 0 },
	);
	check(result.ok);
	const { portfolio, trade } = result.value;
	const { cash } = portfolio;
	check(
		trade.closedQuantity === exit.quantity &&
			portfolio.positionQuantity === 0 &&
			portfolio.averagePrice === 0,
	);
	const { fee, price, quantity, executedAt } = trade.fill;
	const risk = resolveDailyRiskWindow(p.dailyRiskWindow, executedAt, cash);
	check(risk.window === p.dailyRiskWindow);
	return {
		side: "SELL",
		quantity,
		price,
		fee,
		cash,
		realizedPnl: p.realizedPnl + trade.realizedPnl,
		fees: p.fees + fee,
		lastTradeAt: executedAt,
		lastDailyPnl: risk.dailyPnl,
		equity: cash,
	};
}
export function settleReconciliation(id, raw12, raw13, ...observed) {
	check(id === "crossing" || id === "control");
	const source = read(raw12, 12).book,
		market = read(raw13, 13);
	const original = source.pockets[sol],
		flat = market.book.pockets[sol];
	check(
		flat.portfolio.positionQuantity === 0 &&
			flat.enteredAt === null &&
			flat.protection === null,
	);
	const projection = interlockTrialEvents(id).reduce(
		resolveStopInterlock,
		initialStopInterlock(),
	);
	check(projection.status === (id === "crossing" ? "closed" : "flat"));
	// Only the historical three-argument rehearsal derives its own exit. The
	// cloud caller must supply the actual journal value, even for the null control.
	const exit = observed.length === 0 ? projection.exit : observed[0];
	check(observed.length <= 1 && isDeepStrictEqual(exit, projection.exit));
	const broker = exit ? sellProtectedLong(original, exit, "P21N") : null;
	let snapshot = raw13;
	if (broker) {
		// Keep only the verified market context of 13; replace the entire SOL accounting leg.
		const { cash, lastTradeAt, realizedPnl, fees, lastDailyPnl } = broker;
		const book = market.book;
		const pocket = {
			...flat,
			portfolio: { cash, positionQuantity: 0, averagePrice: 0 },
			lastTradeAt,
			realizedPnl,
			fees,
			lastDailyPnl,
			dailyRiskWindow: original.dailyRiskWindow,
			protection: null,
			enteredAt: null,
			pending: null,
		};
		snapshot = JSON.stringify({
			...market,
			book: {
				...book,
				pockets: { ...book.pockets, [sol]: pocket },
				equity: { ...book.equity, [sol]: cash },
				exposure: { ...book.exposure, [sol]: 0 },
			},
		});
	}
	const event = {
		type: "RECONCILE",
		id,
		hash12: snapshotDigest(raw12),
		hash13: snapshotDigest(raw13),
		exit,
		sol12: amounts(original),
		sol13: amounts(flat),
		broker,
		settledHash: snapshotDigest(snapshot),
	};
	check(
		resolveStopReconciliation(initialStopReconciliation(), event).status ===
			"settled",
	);
	return { event, snapshot };
}
