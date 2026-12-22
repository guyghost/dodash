import { isDeepStrictEqual as same } from "node:util";
import {
	continuousBatch,
	normalizePaperPositionProtection,
	resolvePaperStopShadow,
	resolvePassiveReservation,
	STOP_DELIVERY,
} from "@dodash/models";
import { loadShadowEngine } from "../../scripts/paper-stop-shadow-book.mjs";
import { shadowBookFixture } from "../../scripts/paper-stop-shadow-fixture.mjs";
import { syntheticCandles } from "../abc-lab/indicators-fixture.ts";

const {
	products,
	intervalMs,
	firstClose,
	firstDelivery,
	publicationDelayMs,
	arm,
} = STOP_DELIVERY;
const windows = shadowBookFixture();
const reversal = syntheticCandles(2);
windows.push(
	continuousBatch(
		windows.at(-1).series.map(({ productId, candles }) => ({
			productId,
			candles: [...candles.slice(1), ...reversal[productId]],
		})),
	),
);
const batches = windows.map((w, i) =>
	i === 0
		? w
		: continuousBatch(
				w.series.map(({ productId, candles }) => ({
					productId,
					candles: candles.slice(-2),
				})),
			),
);
export function deliveryBatches() {
	return structuredClone(batches);
}
function check(ok) {
	if (!ok) throw Error("INVALID_STEP");
}

function project({ revision, closeAt }, rows) {
	const publishedAt = closeAt + publicationDelayMs;
	const plan = resolvePaperStopShadow({
		rows,
		now: closeAt + 60000,
		publishedAt,
	});
	check(plan.status === "FLAT" || plan.status === "OBSERVE");
	if (revision < firstDelivery) return [];
	return products.map((productId) => {
		const p = plan.positions.find((p) => p.productId === productId);
		return {
			type: "PUBLISH",
			sessionId: `LOCAL-STOP-${productId}`,
			productId,
			revision,
			closeAt,
			publishedAt,
			position: p
				? {
						side: p.side,
						quantity: p.quantity,
						enteredAt: p.enteredAt,
						stop: p.stop,
					}
				: null,
		};
	});
}
function validateBook(book) {
	const { revision, closeAt, configHash } = book;
	check(
		book.version === 1 &&
			book.arm === arm &&
			configHash === STOP_DELIVERY.configHash &&
			Number.isInteger(revision) &&
			closeAt === firstClose + (revision - 1) * intervalMs &&
			windows[revision - 1]?.close === closeAt,
	);
	for (const field of ["pockets", "equity", "exposure", "candles"])
		check(Object.keys(book[field]).length === products.length);
	for (const [i, id] of products.entries()) {
		const p = book.pockets[id];
		check(
			same(book.candles[id], windows[revision - 1].series[i].candles.slice(1)),
		);
		check(
			p.version === 1 &&
				p.productId === id &&
				p.runId === `parity:${id}` &&
				p.arm === arm &&
				p.configHash === configHash &&
				p.closeAt === closeAt &&
				p.revision === revision,
		);
		const mark = book.candles[id].at(-1).close;
		check(
			p.previousMark.price === mark &&
				p.previousMark.candleClosedAt === closeAt &&
				p.previousIndicators.candleClosedAt === closeAt - intervalMs &&
				p.previousIndicators.snapshotId &&
				[1, 5, 20].every((period) =>
					Number.isFinite(p.previousIndicators.periodicReturns[period]),
				),
		);
		const { cash, positionQuantity: q, averagePrice } = p.portfolio;
		check(
			[cash, q, averagePrice, p.realizedPnl, p.fees, p.lastDailyPnl].every(
				Number.isFinite,
			) &&
				p.fees >= 0 &&
				book.equity[id] === cash + q * mark &&
				p.dailyRiskWindow.utcDayStart === closeAt - (closeAt % 86400000) &&
				p.lastDailyPnl === book.equity[id] - p.dailyRiskWindow.openingEquity,
		);
		check(p.enteredAt === (p.protection?.enteredAt ?? null));
		if (q === 0) check(p.protection === null && averagePrice === 0);
		else
			check(
				normalizePaperPositionProtection(p.protection) &&
					p.protection.averagePrice === averagePrice &&
					p.protection.side === (q > 0 ? "LONG" : "SHORT"),
			);
		let exposure = Math.abs(q) * mark;
		if (p.pending !== null) {
			const o = p.pending;
			check(
				o.productId === id &&
					o.type === "LIMIT" &&
					["BUY", "SELL"].includes(o.side) &&
					o.quantity > 0 &&
					o.decisionId === `parity:${id}:decision:${closeAt - intervalMs}`,
			);
			exposure = resolvePassiveReservation({
				currentQuantity: q,
				projectedQuantity: q + (o.side === "BUY" ? o.quantity : -o.quantity),
				mark,
				limitPrice: o.limitPrice,
			}).contribution;
		}
		check(book.exposure[id] === exposure);
	}
}
export function validateDeliveryStep(step) {
	try {
		const { book, decisions, operations, omissions, publications } = step;
		validateBook(book);
		check(same(publications, project(book, decisions)));
		// Gross exposure is updated in product order; only the final row sees all four closes.
		check(
			decisions.at(-1).grossExposure ===
				products.reduce((sum, id) => sum + book.exposure[id], 0),
		);
		const ops = [];
		for (const row of decisions) {
			const { productId: product, order } = row;
			const p = book.pockets[product];
			check(
				same(p.portfolio, {
					cash: row.cash,
					positionQuantity: row.positionQuantity,
					averagePrice: row.averagePrice,
				}) &&
					same(p.protection, row.protection) &&
					row.equity === book.equity[product] &&
					row.lastTradeAt === p.lastTradeAt &&
					row.realizedPnl === p.realizedPnl &&
					row.dailyPnl === p.lastDailyPnl,
			);
			check(
				row.reservation ===
					book.exposure[product] -
						Math.abs(row.positionQuantity) * p.previousMark.price,
			);
			const pending = order?.type === "LIMIT" && row.admission === "APPROVED";
			check(row.dueAt === (pending ? book.closeAt + intervalMs : null));
			if (pending) {
				const { decisionId, strategyIds, productId, ...intent } = p.pending;
				check(same(intent, order) && same(strategyIds, ["breakout"]));
			} else check(p.pending === null);
			for (const settlement of row.settlements)
				ops.push({
					product,
					id: `settle:${settlement.clientOrderId}`,
					kind: "SETTLEMENT",
					settlement,
				});
			if (order && row.admission === "APPROVED")
				ops.push({
					product,
					id: `order:${order.clientOrderId}`,
					kind: "ADMISSION",
					order,
				});
		}
		check(
			same(ops, operations) &&
				Array.isArray(omissions) &&
				omissions.every(
					(o) =>
						products.includes(o.productId) &&
						same(o.strategyIds, ["breakout"]) &&
						Number.isFinite(o.quantity) &&
						o.quantity > 0,
				),
		);
		return step;
	} catch {
		throw Error("INVALID_STEP");
	}
}
export async function computeDeliveryStep(prior, batch) {
	try {
		// The engine retains the candle objects. Never expose the fixture oracle or
		// share the caller's restored book across the asynchronous Tau calculation.
		const previous = structuredClone(prior);
		const cursor = previous === null ? 0 : previous.revision;
		if (previous !== null) validateBook(previous);
		check(cursor < batches.length && same(batch, batches[cursor]));
		const { enduranceIndicators, stepPaperAbcBook } = await loadShadowEngine();
		// The common indicator history slot receives C candles only, never another arm.
		const inputs = await enduranceIndicators(structuredClone(batches[cursor]), {
			control: { cursor },
			books: { A: { candles: previous?.candles } },
		});
		const result = await stepPaperAbcBook({ arm, previous, ...inputs });
		check(result !== "INVALID" && result.next.revision === cursor + 1);
		const { next: book, decisions, operations, omitted: omissions } = result;
		return validateDeliveryStep({
			book,
			decisions,
			operations,
			omissions,
			publications: project(book, decisions),
		});
	} catch (error) {
		throw Error("INVALID_STEP", { cause: error });
	}
}
