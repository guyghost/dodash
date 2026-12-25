import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createOrderIntent } from "@dodash/domain";
import {
	ABC_PROTOCOL,
	multiProductPortfolioMachine,
	paperPassiveRuntimeMachine,
	resolvePaperReplayDailyRisk,
	resolvePassiveAdmission,
} from "@dodash/models";
import { executePaperOrder } from "@dodash/paper-execution";
import { createActor } from "xstate";

const { products, broker, intervalMs, portfolioRisk: limits } = ABC_PROTOCOL;
const midnight = Date.UTC(2026, 11, 24),
	previous = midnight - intervalMs;
const btc = "BTC-USD",
	eth = "ETH-USD",
	sol = "SOL-USD";
function assess(p, phase, closeAt) {
	const result = resolvePaperReplayDailyRisk({
		phase,
		currentWindow: p.window,
		currentDailyPnl: p.dailyPnl,
		wakeAt: closeAt + 1,
		valuation: { ...p.portfolio, mark: p.mark, asOf: closeAt + 1 },
	});
	assert.ok(result.ok);
	Object.assign(p, result.value);
}
function priorPockets() {
	const prices = [80000, 2300, 160, 2];
	return products.map((productId, i) => {
		const long = productId === eth;
		const p = {
			productId,
			portfolio: long
				? { cash: 7800, positionQuantity: 1, averagePrice: 2200 }
				: { cash: 10000, positionQuantity: 0, averagePrice: 0 },
			protection: long
				? {
						side: "LONG",
						enteredAt: previous - intervalMs,
						stopLossPrice: 2180,
					}
				: null,
			mark: {
				price: prices[i],
				source: "HYPERLIQUID_CANDLE_CLOSE",
				timeframe: "FIVE_MINUTE",
				candleClosedAt: previous,
				maxMarketStalenessMs: intervalMs + 1,
			},
			window: { utcDayStart: Date.UTC(2026, 11, 23), openingEquity: 10000 },
			dailyPnl: 0,
		};
		assess(p, "PUBLISH", previous);
		return p;
	});
}
function probe(pockets, reserved, productId, proposedGrossExposure) {
	const actor = createActor(multiProductPortfolioMachine, {
		input: { products, limits },
	}).start();
	try {
		actor.send({ type: "PORTFOLIO_STARTED" });
		for (const p of pockets)
			actor.send({
				type: "PRODUCT_EXPOSURE_REPORTED",
				productId: p.productId,
				dailyPnl: p.dailyPnl,
				grossExposure:
					p.mark.price * Math.abs(p.portfolio.positionQuantity) +
					(p.productId === btc ? reserved : 0),
			});
		const { exposure, dailyPnl } = actor.getSnapshot().context;
		const sum = (record) => products.reduce((s, id) => s + record[id], 0);
		actor.send({ type: "RISK_PROPOSED", productId, proposedGrossExposure });
		const { approved, reasonCode } = actor.getSnapshot().context.lastDecision;
		return {
			exposure: sum(exposure),
			dailyPnl: sum(dailyPnl),
			approved,
			reasonCode,
		};
	} finally {
		actor.stop();
	}
}
function checkpoint() {
	const pockets = priorPockets(),
		p = pockets.find((p) => p.productId === btc);
	const order = {
		clientOrderId: `P21R-BTC-${previous}`,
		productId: btc,
		side: "BUY",
		quantity: 0.01,
		limitPrice: 79000,
		decisionClose: previous,
		intervalMs,
		priorStop: null,
	};
	const admission = {
		...broker,
		session: "P21R",
		cycleId: String(previous),
		decisionId: order.clientOrderId,
		order,
		portfolio: p.portfolio,
		mark: p.mark.price,
		approved: true,
		canTrade: true,
		pending: false,
		allowShort: false,
		availableExposure: limits.maxGrossExposure - 2300,
	};
	const result = resolvePassiveAdmission(admission);
	assert.ok(result.ok);
	const reserved = result.reservation.additional;
	const before = probe(pockets, 0, btc, reserved);
	assert.ok(before.approved);
	const actor = createActor(paperPassiveRuntimeMachine, {
		input: admission,
	}).start();
	try {
		assert.ok(actor.getSnapshot().matches("pending"));
		return { pockets, reserved, parent: actor.getPersistedSnapshot() };
	} finally {
		actor.stop();
	}
}
function open(pockets) {
	for (const p of pockets) {
		assess(p, "OPEN", midnight);
		assert.equal(p.dailyPnl, 0);
		assert.equal(p.window.utcDayStart, midnight);
	}
}
function publish(pockets) {
	for (const p of pockets) {
		p.mark = {
			...p.mark,
			candleClosedAt: midnight,
			price: p.productId === eth ? 2310 : p.mark.price,
		};
		const base = p.window;
		assess(p, "BEFORE_RISK", midnight);
		const evaluated = p.dailyPnl;
		assess(p, "PUBLISH", midnight);
		assert.equal(p.dailyPnl, evaluated);
		assert.equal(p.window, base);
	}
}
function threshold() {
	// Separate from the admitted parent: ETH +100 and SOL -1100 reach the exact limit.
	const pockets = priorPockets(),
		p = pockets.find((p) => p.productId === sol);
	p.portfolio.cash = 8900;
	assess(p, "PUBLISH", previous);
	const before = probe(pockets, 0, btc, 800);
	assert.equal(before.dailyPnl, -limits.maxDailyLoss);
	assert.equal(before.reasonCode, "CONSOLIDATED_DAILY_LOSS_LIMIT");
	open(pockets);
	publish(pockets);
	const after = probe(pockets, 0, btc, 800);
	assert.ok(after.approved);
	return { before, after };
}
function confirm(actor, p) {
	const { admission, resolution } = actor.getSnapshot().context;
	const { order, decisionId, session, cycleId } = admission;
	const intent = createOrderIntent({
		...order,
		decisionId,
		type: "LIMIT",
		strategyIds: ["P21R"],
	});
	assert.ok(intent.ok);
	const result = executePaperOrder(
		p.portfolio,
		intent.value,
		resolution.price,
		resolution.effectiveAt,
		broker,
	);
	assert.ok(result.ok);
	const {
		portfolio,
		trade: { fill },
	} = result.value;
	const { quantity, limitPrice } = order,
		amount = quantity * limitPrice,
		fee = (amount * broker.makerFeeBps) / 10000;
	actor.send({
		type: "FILL_CONFIRMED",
		proof: {
			session,
			cycleId,
			productId: btc,
			side: order.side,
			fill,
			portfolio,
		},
		expectedPortfolio: {
			cash: p.portfolio.cash - amount - fee,
			positionQuantity: quantity,
			averagePrice: (amount + fee) / quantity,
		},
	});
	assert.ok(actor.getSnapshot().matches("filled"));
	p.portfolio = portfolio;
	return fill;
}
function settle(saved, variant) {
	const { pockets, parent, reserved } = structuredClone(saved);
	const actor = createActor(paperPassiveRuntimeMachine, {
		snapshot: parent,
	}).start();
	try {
		const { admission } = actor.getSnapshot().context;
		const { order } = admission;
		assert.deepEqual(admission, parent.context.admission);
		assert.equal(
			resolvePassiveAdmission(admission).reservation.additional,
			reserved,
		);
		actor.send({
			type: "CANDLE_OBSERVED",
			observation: { kind: "MISSING" },
			observedAt: midnight - 1,
		});
		assert.ok(actor.getSnapshot().matches("pending"));
		assert.equal(actor.getSnapshot().context.resolution.kind, "WAIT");
		open(pockets);
		const observation =
			variant === "ambiguous"
				? { kind: "AMBIGUOUS" }
				: {
						kind: "UNIQUE",
						candle: {
							productId: btc,
							start: previous,
							intervalMs,
							open: 80000,
							high: 80000,
							low: variant === "fill" ? 79000 : 79001,
							close: 80000,
						},
					};
		actor.send({
			type: "CANDLE_OBSERVED",
			observation,
			observedAt: midnight + 1,
		});
		if (variant === "ambiguous") {
			assert.ok(actor.getSnapshot().matches("failed"));
			return {
				state: "BLOCKED",
				reason: actor.getSnapshot().context.resolution.reason,
				reserved,
				fills: 0,
			};
		}
		const p = pockets.find((p) => p.productId === btc);
		const fill = variant === "fill" ? confirm(actor, p) : null;
		const state = actor.getSnapshot().value;
		assert.equal(state, fill ? "filled" : "expired");
		assert.equal(actor.getSnapshot().status, "done");
		assert.equal(
			order.clientOrderId,
			parent.context.admission.order.clientOrderId,
		);
		publish(pockets);
		const risk = probe(pockets, 0, sol, 100);
		assert.ok(risk.approved);
		return {
			state,
			reserved: 0,
			quantity: p.portfolio.positionQuantity,
			cash: p.portfolio.cash,
			fee: fill?.fee ?? 0,
			executedAt: fill?.executedAt ?? null,
			dailyPnl: p.dailyPnl,
			risk,
		};
	} finally {
		actor.stop();
	}
}
function resume(path) {
	const raw = readFileSync(path, "utf8");
	// This is a fixed synthetic witness. Reject every substitution, even if valid JSON.
	if (raw !== JSON.stringify(checkpoint()))
		throw Error("INVALID_VARIANT_CHECKPOINT");
	const saved = JSON.parse(raw),
		{
			pockets,
			parent: {
				context: {
					admission: { order },
				},
			},
			reserved,
		} = saved;
	const p = pockets.find((p) => p.productId === eth),
		previousMark = p.mark.price;
	// At 23:59:59.999 the pending parent still consumes exactly one reservation.
	const risk = probe(
		pockets,
		reserved,
		sol,
		limits.maxGrossExposure - 2300 - reserved + 1,
	);
	assert.equal(risk.reasonCode, "CONSOLIDATED_GROSS_EXPOSURE_LIMIT");
	const parent = {
		risk,
		id: order.clientOrderId,
		quantity: order.quantity,
		limit: order.limitPrice,
		reserved,
		due: order.decisionClose + intervalMs,
	};
	const fill = settle(saved, "fill"),
		expiry = settle(saved, "expiry"),
		ambiguous = settle(saved, "ambiguous");
	open(pockets);
	publish(pockets);
	const position = {
		...p.protection,
		...p.portfolio,
		previousMark,
		mark: p.mark.price,
		openingEquity: p.window.openingEquity,
		dailyPnl: p.dailyPnl,
	};
	return {
		midnight,
		position,
		parent,
		fill,
		expiry,
		ambiguous,
		threshold: threshold(),
	};
}
export function runRolloverVariants(dir) {
	const path = join(dir, "variants.json");
	writeFileSync(path, JSON.stringify(checkpoint()), {
		flag: "wx",
		mode: 0o600,
	});
	return JSON.parse(
		execFileSync(
			process.execPath,
			[fileURLToPath(import.meta.url), "--restore", path],
			{ encoding: "utf8", timeout: 30000 },
		),
	);
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	if (process.argv.length !== 4 || process.argv[2] !== "--restore")
		throw Error("INVALID_COMMAND");
	console.log(JSON.stringify(resume(process.argv[3])));
}
