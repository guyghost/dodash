import { continuousBatch, autonomousPolicy as policy } from "@dodash/models";
import {
	createAccounts,
	digest,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { syntheticCandles } from "../abc-lab/indicators-fixture.ts";
import { check } from "./wire.mjs";

const sol = "SOL-USD";

// The first three endurance inputs are exactly the original synthetic prefix.
// Neither the host parity runner nor its oracle belongs in a Worker bundle.
export function qualificationBatch(revision) {
	check([1, 2, 3].includes(revision), "INVALID_CONFIG");
	const current = syntheticCandles(revision - 1);
	const previous = revision > 1 && syntheticCandles(revision - 2);
	return continuousBatch(
		policy.products.map((productId) => ({
			productId,
			candles: previous
				? [previous[productId].at(-1), ...current[productId]]
				: current[productId],
		})),
	);
}

// SOL-only form of autonomousBook. The general historical fixture imports the
// Node day runner and materializes an entire day at module initialization.
export function qualificationQuote(book, hit) {
	check(book.revision === 2 && typeof hit === "boolean");
	const p = book.pockets[sol];
	const quantity = p.portfolio.positionQuantity;
	const slotAt = book.closeAt + (hit ? 120000 : 115000);
	const bid = Math.floor(p.protection.stopLossPrice / 0.01) + (hit ? -1 : 2);
	const level = (offset, size) => ({
		px: ((bid + offset) * 0.01).toFixed(4),
		sz: String(size),
		n: 1,
	});
	return {
		productId: sol,
		slotAt,
		sentAt: slotAt + 5,
		receivedAt: slotAt + 20,
		raw: {
			coin: "SOL",
			time: slotAt,
			levels: [
				[level(0, quantity / 2), level(-1, quantity)],
				[level(1, quantity)],
			],
		},
	};
}

function flat(book, fill) {
	const p = book.pockets[sol];
	check(
		p.portfolio.positionQuantity === 0 &&
			p.protection === null &&
			p.pending === null &&
			p.lastTradeAt === fill.lastTradeAt &&
			p.fees === fill.fees &&
			p.portfolio.cash === fill.cash &&
			p.realizedPnl === fill.realizedPnl &&
			book.equity[sol] === fill.cash &&
			book.exposure[sol] === 0,
	);
}

// These are checks on native effects, never replacement decisions. The shared
// cash ledger reprices fills and fees from the two actual bid levels.
export function qualificationEconomy() {
	const steps = [],
		accounts = createAccounts();
	let book = null,
		fill = null;
	async function advance(engine, seq) {
		if (seq === 5 || seq === 6) {
			const hit = seq === 6;
			const quote = qualificationQuote(book, hit);
			const result = await engine.book(quote);
			if (!hit)
				check(
					Number(quote.raw.levels[0][0].px) >
						book.pockets[sol].protection.stopLossPrice &&
						result.fill === null &&
						digest(result.book) === digest(book),
				);
			else {
				fill = result.fill;
				check(
					fill?.quantity === book.pockets[sol].portfolio.positionQuantity &&
						Number(quote.raw.levels[0][0].px) <=
							book.pockets[sol].protection.stopLossPrice,
				);
				book = result.book;
				accounts.sale({ ...result, raw: quote.raw }, quote);
				flat(book, fill);
			}
		} else if (seq % 2 === 1) {
			const revision = steps.length + 1;
			const step = await engine.candidate(qualificationBatch(revision));
			const p = step.book.pockets[sol],
				row = step.decisions.find((r) => r.productId === sol);
			if (revision === 1) {
				check(
					p.pending?.type === "LIMIT" &&
						p.pending.side === "BUY" &&
						p.pending.quantity > 0 &&
						p.pending.limitPrice > 0 &&
						row.order?.clientOrderId === p.pending.clientOrderId &&
						p.portfolio.positionQuantity === 0 &&
						step.book.exposure[sol] > 0,
				);
			} else if (revision === 2) {
				const order = book.pockets[sol].pending,
					[trade] = row.settlements;
				check(
					row.settlements.length === 1 &&
						trade.outcome === "FILLED" &&
						trade.clientOrderId === order.clientOrderId &&
						trade.price === order.limitPrice &&
						trade.quantity === order.quantity &&
						trade.executedAt === step.book.closeAt &&
						p.portfolio.positionQuantity === order.quantity &&
						p.pending === null &&
						p.protection?.side === "LONG" &&
						p.protection.stopLossPrice > 0 &&
						p.enteredAt === trade.executedAt,
				);
			} else {
				check(row.order === null && !row.settlements.length);
				flat(step.book, fill);
			}
			accounts.publication(step, step.book, false);
			steps.push(step);
			return step.book;
		} else {
			const step = steps.at(-1);
			book = await engine.publish(step);
			check(digest(book) === digest(step.book));
		}
		check(digest(engine.parent()) === digest(book));
		return book;
	}
	return { advance, result: () => ({ book, steps, fill }) };
}
