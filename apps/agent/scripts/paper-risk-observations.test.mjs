// Read-only measurements of frozen B2 and A0. No alternative decisions or parameters.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createOrderIntent } from "@dodash/domain";
import {
	decisionCandlePnl,
	TARGET_EXPOSURE_MIN_CANDLES as depth,
	planTargetExposure,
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

test("P1.3 — observe B2 pre-order marks without changing admissions", () => {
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
	const days = [];
	let orders = 0,
		fees = 0,
		buyCount = 0,
		largeBuys = 0,
		maxBuy = 0,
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
					const fill = unwrap(
						executePaperOrder(
							books[j],
							intent,
							price,
							start + intervalMs,
							cfg.broker,
						),
					);
					books[j] = fill.portfolio;
					fees += fill.trade.fill.fee;
					orders++;
					if (intent.side === "BUY") {
						const notional = price * intent.quantity;
						buyCount++;
						maxBuy = Math.max(maxBuy, notional);
						if (notional > cfg.maxDecisionNotional) largeBuys++;
						day.buys.push({ productId, notional, localPnl: marks[j] });
					} else day.sales++;
				} else rejected++;
			}
			const value = books[j].positionQuantity * price;
			gross += value;
			equity += books[j].cash + value;
			if (books[j].cash < -1e-7 || value < -1e-7) throw Error("LEVERAGE");
		}
		maxGross = Math.max(maxGross, gross);
		maxWeight = Math.max(maxWeight, gross / equity);
		days.push(day);
	}
	const full = ref.windows.find((w) => w.window === "P7_FULL");
	expect(orders).toBe(full.orders);
	expect(days.length).toBe(full.days);
	expect(fees).toBeCloseTo(full.feesUsd, 7);
	expect(equity).toBeCloseTo(full.finalEquity, 7);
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
