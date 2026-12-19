// Offline only. Frozen B2 and A0 controls; independent P1.3a candidate.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createOrderIntent } from "@dodash/domain";
import {
	decisionCandlePnl,
	TARGET_EXPOSURE_MIN_CANDLES as depth,
	openP7PaperDay,
	planTargetExposure,
	resolveP7PaperLimits,
	targetExposureRiskGate,
} from "@dodash/models";
import { executePaperOrder } from "@dodash/paper-execution";
import { checkRisk } from "@dodash/risk";
import { expect, test, vi } from "vitest";
import { loadParityInput } from "../../../packages/backtest/scripts/parity-input.ts";
import { fingerprint, replayMirror } from "./breakout-arms.mjs";

vi.mock("agents", () => ({ Agent: class {} }));
const archive = new URL(
	"../../../docs/analysis/evidence-paper-optimization-2026-12-15/",
	import.meta.url,
);
const json = (path) => JSON.parse(readFileSync(new URL(path, archive), "utf8"));
function unwrap(r) {
	if (!r.ok) throw Error(r.error.code);
	return r.value;
}
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function replayB2(synchronized) {
	const cfg = json("../../../apps/agent/scripts/p7-daily-multi.config.json");
	const summary = json("summary.json");
	const ref = summary.armB.find((x) => x.id === "B2_P7_4PAIRS_HL");
	const bytes = readFileSync(new URL("candles-1d.json", archive));
	expect(createHash("sha256").update(bytes).digest("hex")).toBe(
		summary.datasets.ONE_DAY.sha256,
	);
	const { products, candleCount, intervalMs } = JSON.parse(bytes);
	expect(cfg.products.map((p) => p.productId)).toEqual(ref.products);
	expect(cfg.broker).toEqual(ref.broker);
	const books = cfg.products.map(() => ({
		cash: cfg.initialCapital,
		positionQuantity: 0,
		averagePrice: 0,
	}));
	const full = ref.windows.find((w) => w.window === "P7_FULL");
	const meta = summary.datasets.ONE_DAY;
	expect(intervalMs).toBe(86400000);
	expect(candleCount).toBe(meta.candleCount);
	for (const id of ref.products) {
		const series = products[id];
		if (
			series.length !== candleCount ||
			series.some(
				(c, i) =>
					c.start !== meta.startAt + i * intervalMs ||
					!Number.isFinite(c.close) ||
					c.close <= 0,
			)
		)
			throw Error("GRID");
	}
	const days = [];
	const refusals = [];
	const reasons = {
		CONSOLIDATED_DAILY_LOSS_LIMIT: 0,
		LOCAL_EQUITY_LIMIT: 0,
		GROSS_EQUITY_LIMIT: 0,
	};
	let peak = full.openingCapital,
		previous = peak,
		maxDrawdown = 0;

	let orders = 0,
		fees = 0,
		buyCount = 0,
		largeBuys = 0,
		maxGross = 0,
		maxWeight = 0,
		rejected = 0,
		equity = 0;
	for (let i = depth - 1; i < candleCount; i++) {
		const windows = ref.products.map((p) =>
			products[p].slice(i - depth + 1, i + 1),
		);
		const start = windows[0].at(-1).start;
		const marks = windows.map((w, j) =>
			decisionCandlePnl(w, books[j].positionQuantity),
		);
		const snapshot = {
			closeAt: start + intervalMs,
			products: ref.products,
			marks: windows.map((w, j) => ({
				productId: ref.products[j],
				closeAt: w.at(-1).start + intervalMs,
				previousCloseAt: w.at(-2).start + intervalMs,
				close: w.at(-1).close,
				previousClose: w.at(-2).close,
				cash: books[j].cash,
				positionQuantity: books[j].positionQuantity,
			})),
		};
		const opening = openP7PaperDay(snapshot);
		if (
			!opening ||
			opening.pnl !== sum(marks) ||
			Math.abs(opening.equity - previous - opening.pnl) > 1e-7
		)
			throw Error("INVALID_SNAPSHOT");
		const committed = [];
		const day = {
			close: new Date(start + intervalMs).toISOString(),
			pnl: sum(marks),
			buys: [],
			sales: 0,
		};
		let gross = 0;
		equity = 0;
		for (const [j, { productId, risk }] of cfg.products.entries()) {
			const candles = windows[j];
			const candle = candles.at(-1);
			if (candle.start !== start) throw Error("GRID");
			const price = candle.close;
			const decision = planTargetExposure({
				candles,
				...books[j],
				...cfg.broker,
				costAwareRebalance: cfg.sizingPolicy.costAwareRebalance,
			});
			if (decision.side !== "HOLD") {
				const id = `B2_P7_4PAIRS_HL-P7_FULL-${productId}-${start}`;
				const intent = unwrap(
					createOrderIntent({
						clientOrderId: id,
						decisionId: id,
						strategyIds: cfg.strategyIds,
						productId,
						side: decision.side,
						type: "MARKET",
						quantity: decision.quantity,
						limitPrice: null,
					}),
				);
				const gate = targetExposureRiskGate(decision.side, 0, marks[j]);
				const admission = unwrap(
					checkRisk(
						intent,
						{
							marketPrice: price,
							currentPositionQuantity: books[j].positionQuantity,
							otherExposureNotional: 0,
							dailyPnl: gate.dailyPnlForRisk,
							lastTradeAt: null,
							now: start,
							killSwitchActive: false,
						},
						risk,
					),
				);
				if (admission.status === "APPROVED") {
					// Pure broker preview: commit exactly once only if the extra gate permits it.
					const fill = unwrap(
						executePaperOrder(
							books[j],
							intent,
							price,
							start + intervalMs,
							cfg.broker,
						),
					);
					const settlement = {
						productId,
						closeAt: snapshot.closeAt,
						side: intent.side,
						quantity: intent.quantity,
						price: fill.trade.fill.price,
						fee: fill.trade.fill.fee,
					};
					const reason =
						synchronized && intent.side === "BUY"
							? resolveP7PaperLimits({
									...snapshot,
									committed,
									proposedBuy: settlement,
									killSwitch: false,
								})
							: "ALLOW";
					if (reason !== "ALLOW") {
						if (!Object.hasOwn(reasons, reason)) throw Error(reason);
						reasons[reason]++;
						refusals.push({
							close: day.close,
							productId,
							reason,
							notional: price * intent.quantity,
							pnl: opening.pnl,
							priorCosts: sum(committed.map((c) => c.cost)),
						});
					} else {
						committed.push({
							...settlement,
							cost:
								settlement.fee +
								Math.abs(settlement.price - price) * settlement.quantity,
						});
						books[j] = fill.portfolio;
						fees += fill.trade.fill.fee;
						orders++;
						if (intent.side === "BUY") {
							const notional = price * intent.quantity;
							buyCount++;
							if (notional > cfg.maxDecisionNotional) largeBuys++;
							day.buys.push({ productId, notional, localPnl: marks[j] });
						} else day.sales++;
					}
				} else rejected++;
			}
			const value = books[j].positionQuantity * price;
			gross += value;
			equity += books[j].cash + value;
			if (books[j].cash < -1e-7 || value < -1e-7) throw Error("LEVERAGE");
		}
		maxGross = Math.max(maxGross, gross);
		maxWeight = Math.max(maxWeight, gross / equity);
		const net = equity - previous;
		if (Math.abs(net - day.pnl + sum(committed.map((c) => c.cost))) > 1e-7)
			throw Error("ACCOUNTING");
		peak = Math.max(peak, equity);
		maxDrawdown = Math.max(maxDrawdown, 1 - equity / peak);
		days.push({
			...day,
			net,
			dailyReturn: net / previous,
			weight: gross / equity,
			equity,
			committed,
		});
		previous = equity;
	}
	const avgExposure = sum(days.map((d) => d.weight)) / days.length;
	const worstBy = (key) => {
		const d = days.reduce((a, b) => (a[key] <= b[key] ? a : b));
		return { close: d.close, value: d[key] };
	};
	const report = {
		datasetHash: meta.sha256,
		days: days.length,
		orders,
		fees,
		equity,
		pnl: equity - full.openingCapital,
		maxDrawdown,
		avgExposure,
		maxGross,
		maxWeight,
		localRefusals: rejected,
		reasons,
		refusals,
		worstBeforeOrders: worstBy("pnl"),
		worstNet: worstBy("net"),
		worstReturn: worstBy("dailyReturn"),
		traceHash: fingerprint(days),
	};
	expect(days.length).toBe(full.days);
	expect(maxWeight).toBeLessThanOrEqual(1 + 1e-10);
	if (!synchronized) {
		expect(orders).toBe(full.orders);
		expect(fees).toBeCloseTo(full.feesUsd, 7);
		expect(equity).toBeCloseTo(full.finalEquity, 7);
		expect(avgExposure).toBeCloseTo(full.avgExposure, 10);
		expect(maxDrawdown).toBeCloseTo(full.maxDrawdown, 10);
	}
	return { days, report, buyCount, largeBuys };
}

test("P1.3 — observe B2 pre-order marks without changing admissions", () => {
	const { days, report, buyCount, largeBuys } = replayB2(false);
	const {
		orders,
		fees,
		equity,
		maxGross,
		maxWeight,
		localRefusals: rejected,
	} = report;
	const maxBuy = Math.max(
		...days.flatMap((d) => d.buys.map((b) => b.notional)),
	);
	const losses = [2500, 5000, 10000].map((loss) => {
		const hit = days.filter((d) => d.pnl <= -loss);
		return {
			loss,
			days: hit.length,
			buys: sum(hit.map((d) => d.buys.length)),
			sales: sum(hit.map((d) => d.sales)),
		};
	});
	expect(maxWeight).toBeLessThanOrEqual(1 + 1e-10);
	expect([buyCount, largeBuys, rejected]).toEqual([337, 49, 0]);
	expect(losses.map((d) => [d.days, d.buys, d.sales])).toEqual([
		[58, 8, 32],
		[10, 0, 9],
		[1, 0, 1],
	]);
	const worst = (ds) => ds.sort((a, b) => a.pnl - b.pnl)[0];
	console.log(
		"B2",
		JSON.stringify({
			orders,
			fees,
			equity,
			buyCount,
			largeBuys,
			maxBuy,
			maxGross,
			maxWeight,
			rejected,
			losses,
			worst: worst(days),
			worstWithBuy: worst(days.filter((d) => d.buys.length)),
		}),
	);
});

test("P1.3a V2 — loss permits a genuine sale but never an inversion or kill-switch bypass", () => {
	const cfg = json("../../../apps/agent/scripts/p7-daily-multi.config.json");
	const { risk, productId } = cfg.products[0];
	const gate = targetExposureRiskGate("SELL", -5000, -5000);
	expect(gate.portfolioAdmission).toBe(false);
	const check = (quantity, killSwitchActive) => {
		const intent = unwrap(
			createOrderIntent({
				clientOrderId: "sale-test",
				decisionId: "sale-test",
				strategyIds: cfg.strategyIds,
				productId,
				side: "SELL",
				type: "MARKET",
				quantity,
				limitPrice: null,
			}),
		);
		return unwrap(
			checkRisk(
				intent,
				{
					marketPrice: 100,
					currentPositionQuantity: 1,
					otherExposureNotional: 0,
					dailyPnl: gate.dailyPnlForRisk,
					lastTradeAt: null,
					now: Date.UTC(2025, 0, 1),
					killSwitchActive,
				},
				risk,
			),
		);
	};
	expect(check(1, false).status).toBe("APPROVED");
	expect(check(2, false).reasonCode).toBe("SPOT_SHORT_FORBIDDEN");
	expect(check(1, true).reasonCode).toBe("KILL_SWITCH_ACTIVE");
});

test("P1.3a V3 — two independent synchronized replays against frozen B2", () => {
	const control = replayB2(false);
	const candidate = replayB2(true);
	expect(replayB2(true).report).toEqual(candidate.report);
	expect(replayB2(false).report).toEqual(control.report);
	const first = candidate.report.refusals[0];
	expect(first).toBeDefined();
	const index = candidate.days.findIndex((d) => d.close === first.close);
	expect(index).toBeGreaterThanOrEqual(0);
	expect(fingerprint(candidate.days.slice(0, index))).toBe(
		fingerprint(control.days.slice(0, index)),
	);
	expect(
		control.days[index].buys.some((b) => b.productId === first.productId),
	).toBe(true);
	expect(
		candidate.days[index].buys.some((b) => b.productId === first.productId),
	).toBe(false);
	expect(candidate.days[index].equity).not.toBe(control.days[index].equity);
	expect(candidate.report.reasons).toEqual({
		CONSOLIDATED_DAILY_LOSS_LIMIT: 9,
		LOCAL_EQUITY_LIMIT: 0,
		GROSS_EQUITY_LIMIT: 0,
	});
	expect(candidate.days[index].sales).toBe(1);
	expect(candidate.days[index].buys).toHaveLength(0);
	expect(
		candidate.report.refusals.every((r) => r.pnl - r.priorCosts <= -2500),
	).toBe(true);
	const output = process.env.P7_LIMITS_REPORT;
	if (output) {
		const report = {
			scope: "OFFLINE_B2_ONLY",
			first,
			control: control.report,
			candidate: candidate.report,
		};
		writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, {
			flag: "wx",
		});
	}
});

test.skipIf(process.env.PAPER_RISK_OBSERVATIONS !== "1")(
	"P1.4 — observe closed A0 round trips by execution path",
	async () => {
		const ref = json("../evidence-paper-breakout-comparison-2026-12-19.json")
			.arms.A0_5M_LIVE;
		const input = await loadParityInput("PORTFOLIO");
		const rows = await replayMirror(input);
		expect(fingerprint(rows)).toBe(ref.traceHashes.replay);
		const trades = [];
		for (const id of input.products) {
			let prev = { positionQuantity: 0, realizedPnl: 0 };
			let trade;
			for (const row of rows.filter((r) => r.productId === id)) {
				const fills = row.settlements.filter((s) => s.outcome === "FILLED");
				if (fills.length > 1) throw Error("MULTIPLE");
				if (row.positionQuantity !== 0) {
					if (!prev.positionQuantity)
						trade = { id, entry: row.closeAt, peak: 0, netPeak: 0 };
					// Only prior completed closes, excluding the fill bar and pending exits.
					if (row.dueAt === null && row.closeAt > trade.entry) {
						const quantity = row.positionQuantity;
						const mark = (row.equity - row.cash) / quantity;
						const gross = row.equity - input.initialCapital - row.realizedPnl;
						trade.peak = Math.max(trade.peak, gross);
						const key = `mark-${id}-${row.closeAt}`;
						const intent = unwrap(
							createOrderIntent({
								clientOrderId: key,
								decisionId: key,
								strategyIds: input.strategies.ids,
								productId: id,
								side: quantity > 0 ? "SELL" : "BUY",
								type: "MARKET",
								quantity: Math.abs(quantity),
								limitPrice: null,
							}),
						);
						const exit = unwrap(
							executePaperOrder(
								{
									cash: row.cash,
									positionQuantity: quantity,
									averagePrice: row.averagePrice,
								},
								intent,
								mark,
								row.closeAt + 1,
								{ ...input.broker, allowShort: true },
							),
						);
						if (exit.portfolio.positionQuantity !== 0) throw Error("NOT_FLAT");
						trade.netPeak = Math.max(
							trade.netPeak,
							exit.portfolio.cash - input.initialCapital - row.realizedPnl,
						);
					}
				} else if (prev.positionQuantity) {
					const path = row.settlements.some((s) => s.reason === "PRIOR_STOP")
						? "PRIOR_STOP"
						: fills[0].parentClose === row.closeAt
							? "MARKET"
							: "LIMIT";
					trades.push({
						...trade,
						path,
						pnl: row.realizedPnl - prev.realizedPnl,
						bars: (row.closeAt - trade.entry) / input.intervalMs,
					});
					trade = null;
				}
				prev = row;
			}
			expect(prev.positionQuantity).toBe(0);
		}
		expect(trades.length).toBe(ref.portfolio.closed);
		expect(sum(trades.map((t) => t.pnl))).toBeCloseTo(ref.portfolio.pnl, 7);
		for (const path of ["ALL", "PRIOR_STOP", "MARKET", "LIMIT"]) {
			const group = trades.filter((t) => path === "ALL" || t.path === path);
			const losers = group.filter((t) => t.pnl < 0);
			const positiveMark = losers.filter((t) => t.peak > 1e-7);
			const reversed = losers.filter((t) => t.netPeak > 1e-7);
			expect([
				group.length,
				losers.length,
				positiveMark.length,
				reversed.length,
			]).toEqual(
				{
					ALL: [162, 70, 36, 25],
					PRIOR_STOP: [22, 3, 2, 2],
					MARKET: [99, 62, 31, 20],
					LIMIT: [41, 5, 3, 3],
				}[path],
			);
			console.log(
				path,
				JSON.stringify({
					closed: group.length,
					losses: losers.length,
					lossPnl: sum(losers.map((t) => t.pnl)),
					net: sum(group.map((t) => t.pnl)),
					positiveMarks: positiveMark.length,
					reversed: reversed.length,
					reversedPnl: sum(reversed.map((t) => t.pnl)),
					meanBars: sum(group.map((t) => t.bars)) / group.length,
				}),
			);
		}
	},
	120000,
);
