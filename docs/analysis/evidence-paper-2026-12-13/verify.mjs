// Contrôle hors réseau des exécutions observées, sans rejouer la génération de signaux.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
	evaluatePaperOpenPositionExit,
	evaluatePaperPassiveLimitFill,
} from "../../../models/dist/paper-signal-policy.js";
import { executePaperOrder } from "../../../packages/paper-execution/dist/index.js";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const session = JSON.parse(read("session.json"));
const fills = JSON.parse(read("fills.json"));
const curve = read("equity.csv")
	.trim()
	.split("\n")
	.slice(1)
	.map((line) => line.split(",").map(Number));
const balances = new Map(
	session.openingBalances.map(({ productId, ...account }) => [
		productId,
		account,
	]),
);
const period = session.configuration.intervalSeconds * 1000;
const broker = {
	...session.configuration.broker,
	allowShort: session.configuration.strategyOptions.positionAware,
};
const closeTo = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} ≠ ${b}`);
const misses = [];
let realized = 0;
let fees = 0;
let slippage = 0;
let wins = 0;
let closed = 0;
let limits = 0;
for (const [i, fill] of fills.entries()) {
	const {
		decision,
		expected,
		next,
		executedAt,
		productId,
		quantity,
		side,
		type,
		limitPrice,
		strategyIds,
	} = fill;
	const order = {
		clientOrderId: `observed-${i}`,
		decisionId: `decision-${i}`,
		productId,
		quantity,
		side,
		type,
		limitPrice,
		strategyIds,
	};
	const result = executePaperOrder(
		balances.get(productId),
		order,
		decision.close,
		executedAt,
		broker,
	);
	assert.ok(result.ok);
	const { trade, portfolio } = result.value;
	closeTo(trade.fill.price, expected.price);
	closeTo(trade.fill.fee, expected.fee);
	closeTo(portfolio.cash, expected.cash);
	closeTo(portfolio.positionQuantity, expected.positionQuantity);
	if (trade.closedQuantity > 0) {
		assert.notEqual(expected.realizedPnl, null);
		closeTo(trade.realizedPnl, expected.realizedPnl);
		closed++;
		if (trade.realizedPnl > 0) wins++;
		realized += trade.realizedPnl;
	}
	balances.set(productId, portfolio);
	fees += trade.fill.fee;
	slippage +=
		(side === "BUY" ? 1 : -1) * (trade.fill.price - decision.close) * quantity;
	if (type === "LIMIT") {
		limits++;
		assert.equal(next.start, decision.start + period);
		const check = evaluatePaperPassiveLimitFill({
			orderType: type,
			side,
			limitPrice,
			executionCandle: next,
		});
		if (!check.filled)
			misses.push({
				productId,
				side,
				limitPrice,
				at: new Date(next.start).toISOString(),
				reason: check.reason,
			});
	}
}
for (const { productId, cash, positionQuantity } of session.endingBook) {
	closeTo(balances.get(productId).cash, cash);
	closeTo(balances.get(productId).positionQuantity, positionQuantity);
}
const sumCash = (rows) => rows.reduce((sum, row) => sum + row.cash, 0);
closeTo(
	sumCash(session.endingBook) - sumCash(session.openingBalances),
	realized,
);
assert.equal(
	curve.length,
	Math.floor(session.toExclusiveMs / period) -
		Math.floor(session.fromInclusiveMs / period),
);
let peak = sumCash(session.openingBalances);
let maxDrawdown = 0;
for (const [i, [at, equity]] of curve.entries()) {
	assert.equal(
		at,
		(Math.floor(session.fromInclusiveMs / period) + i + 1) * period,
	);
	peak = Math.max(peak, equity);
	maxDrawdown = Math.max(maxDrawdown, peak - equity);
}
closeTo(curve.at(-1)[1], sumCash(session.endingBook));

// Comparaison isolée de l'horloge d'entrée sur la première bougie de la position BTC.
// Le stop initial reste fixe pour isoler la garde de mèche des autres règles.
const btc = fills.find((f) => f.triggeredAt === 1796988000300);
const compareWick = (enteredAt) =>
	evaluatePaperOpenPositionExit({
		productId: btc.productId,
		timeframeMs: period,
		positionQuantity: btc.quantity,
		averagePrice: btc.expected.price + btc.expected.fee / btc.quantity,
		enteredAt,
		lastCandle: btc.next,
		protection: btc.protection,
		signals: [],
	});
const fromTrigger = compareWick(btc.triggeredAt);
const fromBarEnd = compareWick(btc.next.start + period);
console.log(
	JSON.stringify(
		{
			fills: fills.length,
			closed,
			wins,
			realized,
			fees,
			slippage,
			maxDrawdown,
			limits,
			misses,
			fromTrigger,
			fromBarEnd,
		},
		null,
		2,
	),
);
