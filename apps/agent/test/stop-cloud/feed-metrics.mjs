import { isDeepStrictEqual as same } from "node:util";
import { resolvePaperStopFeedMetrics, STOP_DELIVERY } from "@dodash/models";
import { validateDeliveryStep } from "./economy.mjs";

const product = "SOL-USD";
const index = STOP_DELIVERY.products.indexOf(product);
function requireEvidence(ok) {
	if (!ok) throw Error("INVALID_FEED_EVIDENCE");
}

// Read settlements, never the fee-adjusted average price or the candle close.
export function summarizeFeed(steps, closed) {
	requireEvidence(
		Array.isArray(steps) &&
			steps.length === STOP_DELIVERY.count &&
			closed?.position &&
			closed.fast &&
			closed.slow,
	);
	for (const [i, step] of steps.entries()) {
		validateDeliveryStep(step);
		requireEvidence(step.book.revision === i + 1);
	}
	const [reserved, opened, settled] = steps.slice(-3);
	const { position, publishedAt } = opened.publications[index];
	requireEvidence(
		position &&
			same(position, closed.position) &&
			settled.publications[index].position === null,
	);
	const order = reserved.decisions[index].order;
	const opening = opened.decisions[index],
		closing = settled.decisions[index];
	const entry = opening.settlements[0],
		exit = closing.settlements[0];
	requireEvidence(
		steps
			.slice(0, -2)
			.every(
				(s) =>
					s.decisions[index].settlements.length === 0 &&
					s.decisions[index].positionQuantity === 0,
			) &&
			opening.settlements.length === 1 &&
			closing.settlements.length === 1 &&
			reserved.book.pockets[product].pending?.clientOrderId ===
				entry.clientOrderId &&
			entry.parentClose === reserved.book.closeAt &&
			entry.executedAt === opening.lastTradeAt &&
			same(entry.protection, opening.protection) &&
			order?.quantity === entry.quantity &&
			order.side === (position.side === "LONG" ? "BUY" : "SELL") &&
			closing.order?.clientOrderId === exit.clientOrderId &&
			closing.order.quantity === exit.quantity &&
			closing.order.side === (position.side === "LONG" ? "SELL" : "BUY") &&
			closing.admission === "APPROVED" &&
			exit.parentClose === closing.closeAt &&
			exit.executedAt === closing.lastTradeAt &&
			exit.protection === null,
	);
	const report = resolvePaperStopFeedMetrics({
		entry,
		exit,
		publishedAt,
		closed,
	});
	if (!report.ok) throw Error(report.code);
	const openedPocket = opened.book.pockets[product],
		settledPocket = settled.book.pockets[product];
	requireEvidence(
		openedPocket.fees === report.entryFee &&
			settledPocket.fees === report.entryFee + report.exitFee &&
			Math.abs(report.paperNet - settledPocket.realizedPnl) <= 1e-8 &&
			Math.abs(
				report.paperNet - (closing.cash - reserved.decisions[index].cash),
			) <= 1e-8,
	);
	return report;
}
