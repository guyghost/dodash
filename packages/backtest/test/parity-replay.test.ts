import { type Candle, createProductId, createSignal, ok } from "@dodash/domain";
import {
	DEFAULT_INDICATOR_CONFIG,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import * as models from "@dodash/models";
import { filterPaperEntrySignals } from "@dodash/models";
import { describe, expect, it, vi } from "vitest";
import type { ParityRun } from "../scripts/parity-input.js";
import { runReplay } from "../scripts/parity-replay.js";
import * as passive from "../src/passive-replay.js";
import {
	type PaperAbcProductState,
	type PaperReplayDiagnostic,
	replayBacktest,
	stepPaperAbcProduct,
} from "../src/replay.js";

const step = 300_000;
const first = Date.UTC(2026, 10, 30, 23, 50);
const btc = "BTC-USD";
const eth = "ETH-USD";

// Deterministic strategy and indicator fixtures, not injected order intents.
function fixture(
	sign = 1,
	steps = 5,
	products = [btc],
	cap = 20_000,
	loss = 1_000,
	ethEntryStep = 0,
	startAt = first,
): ParityRun {
	const bar = (
		offset: number,
		open: number,
		close: number,
		low: number,
		high: number,
	): Candle => ({
		start: startAt + offset * step,
		open,
		close,
		low,
		high,
		volume: 100,
	});
	const target = 100 + sign * 2;
	const bars = [
		...Array.from({ length: 200 }, (_, i) => {
			const price = 100 + (sign * (i - 200)) / 100;
			return bar(i - 200, price, price, price - 0.1, price + 0.1);
		}),
		bar(0, 100, 100, 99.9, 100.1),
		bar(1, 100 - sign * 0.1, 100 + sign * 0.08, 99.8, 100.2),
		bar(2, 100, target, Math.min(100, target), Math.max(100, target)),
		bar(3, target, target, 97, 103),
		bar(4, 100, 100, 99, 101),
		bar(5, 100, 100, 99.9, 100.1),
		bar(6, 100, 100.1, 99.9, 100.2),
		bar(7, 100.1, 100.2, 100, 100.3),
	].slice(0, 200 + steps);
	const prepared = bars.map((c, i): IndicatorSnapshot | null =>
		i < 199
			? null
			: {
					snapshotId: `snap-${i}`,
					candleClosedAt: c.start,
					rsi: 50,
					emaFast: 100 + sign * 0.1,
					emaSlow: 100,
					macd: sign,
					atr: 0.2,
					historicalVolatility: 0,
					momentum: sign,
					periodicReturns: { "1": 0 },
					ohlcvVwap: 100,
					tradeVwap: null,
					orderBookVwap: null,
					bidAskSpread: null,
					relativeVolume: 1,
					volumeSpike: false,
					volumeTrend: 0,
					vwapDeviation: 0,
					trendStrength: 35,
				},
	);
	return {
		scope: "PORTFOLIO",
		products,
		intervalMs: step,
		warmup: 200,
		candles: Object.fromEntries(products.map((id) => [id, bars])),
		snapshots: Object.fromEntries(products.map((id) => [id, prepared])),
		leaderIndicatorsByStart: Object.fromEntries(
			prepared.flatMap((s) => (s ? [[s.candleClosedAt, s]] : [])),
		),
		datasetHash: "fixture",
		configHash: "fixture",
		indicators: DEFAULT_INDICATOR_CONFIG,
		initialCapital: 10_000,
		maxDecisionNotional: 2500,
		minNetQuantity: 1e-6,
		allowShort: true,
		broker: { feeBps: 6, makerFeeBps: 1, slippageBps: 2 },
		policy: {
			enabled: true,
			allowShort: true,
			riskBudgetSizing: true,
			executionStyle: "LIMIT_PASSIVE",
			passiveExecution: "NEXT_PRIMARY_CLOSE",
			candleLimit: 200,
		},
		risk: {
			maxGrossExposure: 20_000,
			maxDailyLoss: 1_000,
			maxOrderNotional: 2500,
			maxPositionNotional: 10_000,
			cooldownMs: step,
			stopLossBps: 50,
			takeProfitBps: 150,
			atrStopLossMultiple: 1.8,
			atrTakeProfitMultiple: 3.5,
		},
		portfolioRisk: {
			maxGrossExposure: cap,
			maxDailyLoss: loss,
		} as ParityRun["portfolioRisk"],
		strategies: {
			ids: ["ema-cross"],
			get: () => undefined,
			evaluateAll({ productId, candles, previousIndicators }) {
				const start = candles.at(-1)!.start;
				expect(candles).toHaveLength(200);
				expect(previousIndicators?.candleClosedAt).toBe(start - step);
				if (
					start !== startAt + (productId === eth ? ethEntryStep * step : 0) &&
					start < startAt + 6 * step
				)
					return ok([]);
				const signal = createSignal({
					strategyId: "ema-cross",
					productId,
					side: sign > 0 ? "BUY" : "SELL",
					reasonCode: "TEST_ENTRY",
					confidence: 1,
					suggestedSize: 1,
				});
				if (!signal.ok) throw new Error("INVALID_SIGNAL");
				return ok([signal.value]);
			},
		},
	};
}

describe("P1.7c V2 — resumable A0 pocket", () => {
	function pocket(sign: number) {
		const input = fixture(
			sign,
			4,
			[btc],
			20_000,
			1_000,
			0,
			Date.UTC(2026, 11, 1) - 4 * step,
		);
		const product = createProductId(btc);
		if (!product.ok) throw Error("FIXTURE");
		const rows: Parameters<PaperReplayDiagnostic["commit"]>[0][] = [];
		const indices: number[] = [];
		const diagnostic: PaperReplayDiagnostic = {
			warmup: 200,
			marketMode: "PAPER_WAKE",
			passiveAnchor: "SETTLEMENT_CLOSE",
			dailyRiskMode: "PREVIOUS_MARK",
			priorStopMode: "STOP_FIRST",
			abc: {
				arm: "A",
				configHash: models.ABC_PROTOCOL.arms.A.configHash,
				record: vi.fn(),
			},
			beforeStep: async (index) => {
				indices.push(index);
			},
			propose: () => null,
			commit: (row) => rows.push(row),
		};
		const config = {
			...input,
			productId: product.value,
			runId: `parity:${btc}`,
			agentId: "parity",
			paperSignalPolicy: input.policy,
		};
		const snapshots = input.snapshots[btc]!;
		const stepOnce = (previous: PaperAbcProductState | null, index: number) =>
			stepPaperAbcProduct(
				previous,
				input.candles[btc]!.slice(previous ? index - 199 : 0, index + 1),
				config,
				snapshots[index]!,
				diagnostic,
				previous ? undefined : snapshots[199]!,
			);
		return { input, stepOnce, rows, indices, diagnostic };
	}

	it.each([1, -1])(
		"restores passive intents, prior stops and UTC marks without re-evaluating history (sign=%i)",
		async (sign) => {
			const { input, stepOnce, rows, indices } = pocket(sign);
			const reference = await runReplay(
				input,
				"PAPER_WAKE",
				"SETTLEMENT_CLOSE",
				"PREVIOUS_MARK",
				"STOP_FIRST",
			);
			let state: PaperAbcProductState | null = null;
			let fees = 0;
			for (const [i, row] of reference.entries()) {
				const json = JSON.stringify(state);
				const result = await stepOnce(state, i + 200);
				expect(JSON.stringify(state)).toBe(json);
				if (!result.ok) throw Error(result.error.code);
				state = JSON.parse(JSON.stringify(result.value));
				for (const settlement of row.settlements) fees += settlement.fee ?? 0;
				expect(state).toEqual(result.value);
				expect(state).toMatchObject({
					closeAt: row.closeAt,
					revision: i + 1,
					fees,
					protection: row.protection,
					realizedPnl: row.realizedPnl,
					lastDailyPnl: row.dailyPnl,
					lastTradeAt: row.lastTradeAt,
				});
				expect(state?.pending?.clientOrderId ?? null).toBe(
					row.dueAt ? row.order?.clientOrderId : null,
				);
				const { grossExposure, reservation, ...expected } = row;
				expect(rows[i]).toEqual(expected);
			}
			expect(indices).toEqual([200, 201, 202, 203]);
			expect(rows[3]?.settlements[0]?.reason).toBe("PRIOR_STOP");
			expect(state?.previousIndicators).toEqual(input.snapshots[btc]![202]);
			expect(state?.dailyRiskWindow.utcDayStart).toBe(Date.UTC(2026, 11, 1));
		},
	);
	it("checkpoints a portfolio refusal as a decision without a pending order", async () => {
		const { stepOnce, rows, diagnostic } = pocket(1);
		diagnostic.propose = () => "CONSOLIDATED_GROSS_EXPOSURE_LIMIT";
		const result = await stepOnce(null, 200);
		expect(rows[0]).toMatchObject({
			admission: "REJECTED",
			rejection: "CONSOLIDATED_GROSS_EXPOSURE_LIMIT",
		});
		expect(result).toMatchObject({
			ok: true,
			value: { revision: 1, pending: null, fees: 0 },
		});
	});
	it("rejects a stale or foreign checkpoint before invoking callbacks", async () => {
		const { stepOnce, indices } = pocket(1);
		const first = await stepOnce(null, 200);
		if (!first.ok) throw Error(first.error.code);
		const state = first.value;
		for (const bad of [
			{ ...state, runId: "other" },
			{ ...state, arm: "C" as const },
			{ ...state, configHash: "other" },
			{ ...state, revision: 0 },
			{ ...state, closeAt: state.closeAt + step },
			{ ...state, fees: NaN },
			{ ...state, previousMark: { ...state.previousMark, price: 50 } },
			{ ...state, pending: { ...state.pending!, clientOrderId: "collision" } },
		]) {
			expect((await stepOnce(bad, 201)).ok).toBe(false);
		}
		expect(indices).toEqual([200]);
	});
});

describe("P0.6e prior stop before evaluation", () => {
	const modes = ["PAPER_WAKE", "SETTLEMENT_CLOSE", "PREVIOUS_MARK"] as const;
	const replay = (input: ParityRun) => runReplay(input, ...modes, "STOP_FIRST");
	const midnight = Date.UTC(2026, 11, 1);
	const endingAtMidnight = (sign: number) =>
		fixture(sign, 4, [btc], 100, 1_000, 0, midnight - 4 * step);

	it.each([1, -1])(
		"P1.2 V2 — directional mode preserves exit and priority stop (%i)",
		async (sign) => {
			const input = endingAtMidnight(sign);
			const record = vi.fn();
			const rows = await replay({
				...input,
				breakoutDiagnostic: { mode: "DIRECTIONAL", record },
			});
			expect(rows).toEqual(await replay(endingAtMidnight(sign)));
			expect(rows[3]?.settlements[0]?.reason).toBe("PRIOR_STOP");
			expect(record).not.toHaveBeenCalled();
		},
	);

	it.each([1, -1])(
		"P1.5a V2 — previous wick ignored, next gap exits at MARKET, not at break-even (%i)",
		async (sign) => {
			const input = fixture(sign, 4);
			const bars = [...input.candles[btc]!];
			const arm = 100 + sign * 0.51,
				gap = 100 - sign * 0.25;
			bars[202] = {
				...bars[202]!,
				open: 100,
				close: arm,
				low: Math.min(100, arm),
				high: Math.max(100, arm),
			};
			bars[203] = {
				...bars[203]!,
				open: gap,
				close: gap,
				low: gap - 0.01,
				high: gap + 0.01,
			};
			const scenario = { ...input, candles: { [btc]: bars } };
			const record = vi.fn();
			const baseline = await replay(scenario);
			const rows = await replay({
				...scenario,
				breakEvenDiagnostic: { mode: "NET_AT_CLOSE", record },
			});
			expect(rows.slice(0, 2)).toEqual(baseline.slice(0, 2));
			expect(record).toHaveBeenCalledTimes(1);
			expect(rows[2]!.order).toBeNull();
			expect(rows[2]!.positionQuantity).toBe(sign);
			expect(rows[2]!.protection!.stopLossPrice).toBe(record.mock.calls[0]![4]);
			expect(baseline[3]!.positionQuantity).toBe(sign);
			expect(rows[3]!.order?.type).toBe("MARKET");
			expect(rows[3]!.settlements[0]!.price).toBeCloseTo(
				gap * (1 - sign * 0.0002),
				9,
			);
			expect(rows[3]!.realizedPnl).toBeLessThan(0);
			expect(rows[3]!.protection).toBeNull();
		},
	);
	it.each([1, -1])(
		"P1.5a V2 — pending LIMIT keeps the passive anchor and PRIOR_STOP precedence (%i)",
		async (sign) => {
			const record = vi.fn();
			const rows = await replay({
				...endingAtMidnight(sign),
				breakEvenDiagnostic: { mode: "NET_AT_CLOSE", record },
			});
			expect(rows).toEqual(await replay(endingAtMidnight(sign)));
			expect(rows[3]!.settlements[0]!.reason).toBe("PRIOR_STOP");
			expect(record).not.toHaveBeenCalled();
		},
	);

	it("V1 defaults to EVALUATE_ALWAYS and rejects incompatible modes before evaluation", async () => {
		const input = fixture(1, 4);
		const evaluate = vi.spyOn(input.strategies, "evaluateAll");
		for (const [market, anchor, daily, stop] of [
			["NEXT_OPEN", "FILL_PRICE", "CURRENT_CLOSE", "STOP_FIRST"],
			["PAPER_WAKE", "FILL_PRICE", "CURRENT_CLOSE", "STOP_FIRST"],
			["PAPER_WAKE", "SETTLEMENT_CLOSE", "CURRENT_CLOSE", "STOP_FIRST"],
			[...modes, "UNKNOWN" as never],
		] as const)
			await expect(
				runReplay(input, market, anchor, daily, stop),
			).rejects.toThrow("INVALID_BACKTEST_CONFIG");
		expect(evaluate).not.toHaveBeenCalled();
		const control = await runReplay(input, ...modes);
		expect(evaluate).toHaveBeenCalledTimes(4);
		expect(await runReplay(input, ...modes, "EVALUATE_ALWAYS")).toEqual(
			control,
		);
		expect((await replay(input)).slice(0, 3)).toEqual(control.slice(0, 3));
	});

	it("V1 still evaluates expiry, fill and an ordinary stop without a passive parent", async () => {
		for (const expire of [true, false]) {
			const input = fixture(1, 3);
			const bars = input.candles[btc]!.map((c, i) => {
				if (expire && i === 201)
					return { ...c, open: 101, low: 101, close: 101, high: 102 };
				return i === 202 ? { ...c, close: 99, low: 98 } : c;
			});
			const scenario = { ...input, candles: { [btc]: bars } };
			const evaluate = vi.spyOn(input.strategies, "evaluateAll");
			const rows = await replay(scenario);
			expect(evaluate).toHaveBeenCalledTimes(3);
			expect(rows[1]!.settlements[0]!.outcome).toBe(
				expire ? "EXPIRED" : "FILLED",
			);
			expect(rows[1]!.dueAt).toBeNull();
			if (!expire)
				expect(rows[2]!.order).toMatchObject({ type: "MARKET", side: "SELL" });
			expect(rows).toEqual(await runReplay(scenario, ...modes));
		}
	});

	it.each([1, -1])(
		"V1/V4 cancels double contact before one final midnight MARKET with a capped portfolio (sign=%i)",
		async (sign) => {
			const input = endingAtMidnight(sign);
			const rows = await replay(input);
			expect(rows).toHaveLength(4);
			const parent = rows[2]!;
			const row = rows[3]!;
			const referencePrice = 100 + sign * 2;
			const price = referencePrice * (1 - sign * 0.0002);
			const fee = price * 0.0006;
			const cash = parent.cash + sign * price - fee;
			expect(parent.order).toMatchObject({
				type: "LIMIT",
				limitPrice: referencePrice,
			});
			expect(parent.protection).not.toBeNull();
			expect(parent.dueAt).toBe(midnight);
			expect(parent.grossExposure).toBe(referencePrice);
			expect(row.order!.clientOrderId).not.toBe(parent.order!.clientOrderId);
			expect(row).toMatchObject({
				closeAt: midnight,
				signals: [],
				admission: "APPROVED",
				rejection: null,
				order: {
					type: "MARKET",
					side: sign > 0 ? "SELL" : "BUY",
					quantity: 1,
					limitPrice: null,
				},
				settlements: [
					{
						clientOrderId: parent.order!.clientOrderId,
						parentClose: midnight - step,
						outcome: "CANCELLED",
						reason: "PRIOR_STOP",
						executedAt: null,
						fee: null,
						price: null,
						quantity: null,
						protection: parent.protection,
					},
					{
						clientOrderId: row.order!.clientOrderId,
						parentClose: midnight,
						outcome: "FILLED",
						referencePrice,
						executedAt: midnight + 1,
						quantity: 1,
						protection: null,
					},
				],
				lastTradeAt: midnight + 1,
				positionQuantity: 0,
				protection: null,
				dueAt: null,
				reservation: 0,
				grossExposure: 0,
				dailyOpening: {
					openingEquity: parent.equity,
					previousQuantity: sign,
					beforeRiskPnl: 0,
					publishedPnl: row.dailyPnl,
				},
			});
			expect(row.settlements[1]!.price).toBeCloseTo(price, 10);
			expect(row.settlements[1]!.fee).toBeCloseTo(fee, 10);
			expect(row.cash).toBeCloseTo(cash, 10);
			expect(row.equity).toBe(row.cash);
			expect(row.dailyPnl).toBeCloseTo(cash - parent.equity, 10);
			expect(await replay(endingAtMidnight(sign))).toEqual(rows);
		},
	);

	it.each(["wrong side", "oversized"])(
		"V1/V4 guards a %s parent at double contact",
		async (fault) => {
			const input = endingAtMidnight(1);
			const evaluate = vi.spyOn(input.strategies, "evaluateAll");
			// Corrupt the passive parent only, keeping the real machine and broker.
			const accept = passive.acceptPassiveOrder;
			const spy = vi
				.spyOn(passive, "acceptPassiveOrder")
				.mockImplementation((intent, close, interval, protection) => {
					if (!protection) return accept(intent, close, interval, protection);
					return fault === "wrong side"
						? accept(intent, close, interval, { ...protection, side: "SHORT" })
						: accept({ ...intent, quantity: 2 }, close, interval, protection);
				});
			try {
				if (fault === "wrong side")
					await expect(replay(input)).rejects.toThrow("INVALID_PRIOR_STOP");
				else {
					const rows = await replay(input);
					expect(rows[3]).toMatchObject({
						order: { type: "MARKET", side: "SELL", quantity: 1 },
						positionQuantity: 0,
					});
				}
				expect(evaluate).toHaveBeenCalledTimes(3);
			} finally {
				spy.mockRestore();
			}
		},
	);

	it("V4 fails closed on a stale mark before admitting the midnight reduction", async () => {
		const assess = models.resolvePaperReplayDailyRisk;
		const spy = vi
			.spyOn(models, "resolvePaperReplayDailyRisk")
			.mockImplementation((input) => {
				const { valuation, phase, wakeAt } = input;
				if (phase !== "BEFORE_RISK" || wakeAt !== midnight + 1)
					return assess(input);
				return assess({
					...input,
					valuation: {
						...valuation,
						mark: { ...valuation.mark!, candleClosedAt: midnight - step },
					},
				});
			});
		try {
			await expect(replay(endingAtMidnight(1))).rejects.toThrow(
				"INVALID_REPLAY_DAILY_RISK",
			);
		} finally {
			spy.mockRestore();
		}
	});

	it("V4 publishes a vetoed reduction once at midnight without fill, fee, new snapshot or protection change", async () => {
		const input = endingAtMidnight(1);
		const product = createProductId(btc);
		if (!product.ok) throw Error("INVALID_PRODUCT");
		const rows: Omit<models.ParityRow, "grossExposure" | "reservation">[] = [];
		const result = await replayBacktest(
			input.candles[btc]!,
			{
				...input,
				agentId: "parity",
				runId: "veto",
				productId: product.value,
				paperSignalPolicy: input.policy,
			},
			{ config: input.indicators, snapshots: input.snapshots[btc]! },
			{
				paperDiagnostic: {
					marketMode: "PAPER_WAKE",
					passiveAnchor: "SETTLEMENT_CLOSE",
					dailyRiskMode: "PREVIOUS_MARK",
					priorStopMode: "STOP_FIRST",
					warmup: input.warmup,
					async beforeStep() {},
					propose(order, current, pnl, projected) {
						if (order.type !== "MARKET") return null;
						expect([current, pnl, projected]).toEqual([1, 0, 0]);
						return "CONSOLIDATED_KILL_SWITCH";
					},
					commit(row, indicators) {
						if (row.closeAt === midnight) expect(indicators).toBeNull();
						rows.push(row);
					},
				},
			},
		);
		expect(result.ok).toBe(true);
		expect(rows).toHaveLength(4);
		const parent = rows[2]!;
		expect(rows[3]).toMatchObject({
			closeAt: midnight,
			admission: "REJECTED",
			rejection: "CONSOLIDATED_KILL_SWITCH",
			signals: [],
			order: { type: "MARKET", side: "SELL", quantity: 1 },
			settlements: [
				{
					outcome: "CANCELLED",
					reason: "PRIOR_STOP",
					fee: null,
					protection: parent.protection,
				},
			],
			cash: parent.cash,
			positionQuantity: 1,
			protection: parent.protection,
			lastTradeAt: parent.lastTradeAt,
			dueAt: null,
			dailyPnl: 0,
			dailyOpening: {
				openingEquity: parent.equity,
				beforeRiskPnl: 0,
				publishedPnl: 0,
			},
		});
	});

	it("V2 skips the cached snapshot and strategies, then resumes with the last evaluated snapshot and full price window", async () => {
		const input = fixture();
		const snapshots = input.snapshots[btc]!;
		const evaluate = input.strategies.evaluateAll;
		const seen: number[] = [];
		const strategies: ParityRun["strategies"] = {
			...input.strategies,
			evaluateAll(context) {
				const start = context.candles.at(-1)!.start;
				seen.push(start);
				if (start === first + 2 * step) {
					// The cache shape was already validated; no step may read this slot now.
					Object.defineProperty(snapshots, 203, {
						get() {
							throw Error("STOP_SNAPSHOT_READ");
						},
					});
				}
				if (start === first + 3 * step) throw Error("STOP_STRATEGY_CALLED");
				if (start === first + 4 * step) {
					expect(context.previousIndicators).toBe(snapshots[202]);
					expect(context.candles).toEqual(input.candles[btc]!.slice(-200));
					return ok([]);
				}
				return evaluate(context);
			},
		};
		const rows = await replay({ ...input, strategies });
		expect(seen).toEqual([0, 1, 2, 4].map((i) => first + i * step));
		expect(rows[3]!.signals).toEqual([]);
		expect(rows[4]).toMatchObject({
			settlements: [],
			cash: rows[3]!.cash,
			lastTradeAt: rows[3]!.lastTradeAt,
		});
	});

	it("V2 still reports SIGNAL on a polluted stop row despite identical books", async () => {
		const input = fixture(1, 4);
		const rows = await replay(input);
		const manifest: models.ParityManifest = {
			scope: input.scope,
			products: input.products,
			firstClose: first + step,
			count: 4,
			intervalMs: step,
			initialCapital: input.initialCapital,
			datasetHash: input.datasetHash,
			configHash: input.configHash,
			convention: "NEXT_PRIMARY_CLOSE",
			portfolioRisk: input.portfolioRisk,
			market: { agent: "PAPER_WAKE", replay: "PAPER_WAKE", wakeOffsetMs: 1 },
			passiveAnchor: { agent: "SETTLEMENT_CLOSE", replay: "SETTLEMENT_CLOSE" },
			dailyRisk: { agent: "PREVIOUS_MARK", replay: "PREVIOUS_MARK" },
			priorStop: { agent: "STOP_FIRST", replay: "STOP_FIRST" },
		};
		const agent = {
			manifest,
			rows,
			version: "fixture",
			orchestration: "SYNCHRONIZED" as const,
		};
		const polluted = rows.map((row, i) =>
			i === 3 ? { ...row, signals: rows[0]!.signals } : row,
		);
		expect(
			models.comparePaperReplayParity({
				manifest,
				agent,
				replay: { ...agent, rows: polluted },
			}),
		).toMatchObject({
			status: "DIVERGENT",
			divergentRows: 1,
			first: { code: "SIGNAL", closeAt: first + 4 * step },
		});
	});
});

describe("P0.6d paper wake UTC daily risk", () => {
	const midnight = Date.UTC(2026, 11, 1);
	const replay = (input: ParityRun) =>
		runReplay(input, "PAPER_WAKE", "SETTLEMENT_CLOSE", "PREVIOUS_MARK");

	it("V1 keeps CURRENT_CLOSE by default and rejects incompatible diagnostics", async () => {
		const input = fixture(1, 2);
		const control = await runReplay(input, "PAPER_WAKE", "SETTLEMENT_CLOSE");
		expect(control).toEqual(
			await runReplay(input, "PAPER_WAKE", "SETTLEMENT_CLOSE", "CURRENT_CLOSE"),
		);
		expect(control[1]!.dailyPnl).toBe(0);
		await expect(
			runReplay(input, "NEXT_OPEN", "FILL_PRICE", "PREVIOUS_MARK"),
		).rejects.toThrow("INVALID_BACKTEST_CONFIG");
		await expect(
			runReplay(input, "PAPER_WAKE", "FILL_PRICE", "PREVIOUS_MARK"),
		).rejects.toThrow("INVALID_BACKTEST_CONFIG");
		await expect(
			runReplay(input, "PAPER_WAKE", "SETTLEMENT_CLOSE", "UNKNOWN" as never),
		).rejects.toThrow("INVALID_BACKTEST_CONFIG");
	});

	it("V1/V2 opens flat before the midnight LIMIT and charges maker fees before risk", async () => {
		const [start, row] = await replay(fixture(1, 2));
		expect(start).toMatchObject({
			settlements: [],
			dailyPnl: 0,
			dailyOpening: {
				previousMark: null,
				previousQuantity: 0,
				previousCash: 10_000,
				openingEquity: 10_000,
				beforeRiskPnl: 0,
				publishedPnl: 0,
			},
		});
		expect(row).toMatchObject({
			closeAt: midnight,
			settlements: [{ outcome: "FILLED", price: 100, fee: 0.01 }],
			order: null,
			positionQuantity: 1,
			dailyOpening: {
				previousMark: { price: 100, candleClosedAt: midnight - step },
				previousCash: 10_000,
				previousQuantity: 0,
				openingEquity: 10_000,
			},
		});
		expect(row!.dailyPnl).toBeCloseTo(0.08 - 0.01, 10);
		expect(row!.dailyOpening!.beforeRiskPnl).toBe(row!.dailyPnl);
		expect(row!.dailyOpening!.publishedPnl).toBe(row!.dailyPnl);
	});

	it("V2 expires a non-contact LIMIT at midnight without fees or exposure", async () => {
		const input = fixture(1, 2);
		const candles = {
			[btc]: input.candles[btc]!.map((c, i) =>
				i === 201 ? { ...c, open: 101, low: 101, close: 101, high: 102 } : c,
			),
		};
		const [, row] = await replay({ ...input, candles });
		expect(row).toMatchObject({
			closeAt: midnight,
			settlements: [{ outcome: "EXPIRED", reason: "LIMIT_NOT_CROSSED" }],
			reservation: 0,
			grossExposure: 0,
			cash: 10_000,
			dailyPnl: 0,
			dailyOpening: {
				openingEquity: 10_000,
				beforeRiskPnl: 0,
				publishedPnl: 0,
			},
		});
	});

	it("V2 allows a midnight MARKET reduction without inversion and gates ETH on BTC's net published loss", async () => {
		const mark = 100.08;
		const close = mark - 1;
		const price = close * (1 - 0.0002);
		const fee = price * 0.0006;
		const cash = 10_000 - 100.01;
		const openingEquity = cash + mark;
		const loss = openingEquity - (cash + (price - fee));
		// At -1 both guards must permit the reduction. Only the published
		// post-fill loss (including taker fees) reaches ETH's exact boundary.
		for (const limit of [1, loss, loss + 1e-6]) {
			const input = fixture(1, 3, [btc, eth], 20_000, limit, 2, first - step);
			const risk = { ...input.risk, maxDailyLoss: 1 };
			const candles = {
				[btc]: input.candles[btc]!.map((c, i) =>
					i === 202 ? { ...c, open: mark, close, low: 98, high: mark } : c,
				),
				[eth]: input.candles[eth]!.map((c, i) =>
					i === 202 ? { ...c, open: 100, close: 100.1, low: 99, high: 101 } : c,
				),
			};
			const rows = await replay({ ...input, candles, risk });
			expect(rows[4]).toMatchObject({
				productId: btc,
				closeAt: midnight,
				admission: "APPROVED",
				order: { type: "MARKET", side: "SELL", quantity: 1 },
				settlements: [{ outcome: "FILLED", executedAt: midnight + 1, price }],
				positionQuantity: 0,
				dailyOpening: { openingEquity, beforeRiskPnl: -1, publishedPnl: -loss },
				dailyPnl: -loss,
			});
			expect(rows[4]!.settlements[0]!.fee).toBeCloseTo(fee, 10);
			expect(rows[5]).toMatchObject({
				productId: eth,
				dailyPnl: 0,
				dailyOpening: { openingEquity: 10_000, beforeRiskPnl: 0 },
				admission: limit <= loss ? "REJECTED" : "APPROVED",
				rejection: limit <= loss ? "CONSOLIDATED_DAILY_LOSS_LIMIT" : null,
				reservation: limit <= loss ? 0 : 100.1,
			});
		}
	});

	it("V2 retains the midnight loss for a later local re-entry at and just below the limit", async () => {
		const input = fixture(1, 7, [eth], 20_000, 1_000, 0, first - step);
		const candles = {
			[eth]: input.candles[eth]!.map((c, i) =>
				i === 202 ? { ...c, open: 100, close: 99, low: 98, high: 100 } : c,
			),
		};
		const product = { ...input, candles, scope: "PRODUCT" as const };
		const baseline = await replay(product);
		const loss = baseline[1]!.equity - baseline[2]!.cash;
		expect(loss).toBeGreaterThan(1);
		for (const maxDailyLoss of [loss, loss + 1e-6]) {
			const risk = { ...input.risk, maxDailyLoss };
			const rows = await replay({ ...product, risk });
			expect(rows[6]).toMatchObject({
				dailyPnl: -loss,
				order: { side: "BUY", type: "LIMIT" },
				admission: maxDailyLoss === loss ? "REJECTED" : "APPROVED",
				rejection: maxDailyLoss === loss ? "DAILY_LOSS_LIMIT" : null,
			});
		}
	});

	it.each([1, -1])(
		"V1 holds the previous mark, not cost or current close, across midnight and the next step (sign=%i)",
		async (sign) => {
			const input = fixture(sign, 4, [btc], 20_000, 1_000, 0, first - step);
			const mark = 100 + sign * 0.08;
			for (const move of [0.04, 0.1]) {
				const candles = {
					[btc]: input.candles[btc]!.map((c, i) =>
						i >= 202
							? {
									...c,
									open: mark,
									close: mark + sign * (i === 202 ? move : 0.12),
									low: mark - 0.13,
									high: mark + 0.13,
								}
							: c,
					),
				};
				const rows = await replay({ ...input, scope: "PRODUCT", candles });
				const prior = rows[1]!;
				expect(prior.averagePrice).not.toBe(mark);
				expect(rows[2]).toMatchObject({
					closeAt: midnight,
					settlements: [],
					order: null,
					dailyOpening: {
						previousQuantity: sign,
						previousCash: prior.cash,
						previousMark: { price: mark, candleClosedAt: midnight - step },
						openingEquity: prior.cash + sign * mark,
					},
				});
				expect(rows[2]!.dailyPnl).toBeCloseTo(move, 10);
				expect(rows[3]!.dailyOpening).toBeUndefined();
				expect(rows[3]!.dailyPnl).toBeCloseTo(0.12, 10);
			}
		},
	);
});

describe("P0.5 synchronized signed replay", () => {
	it("V1/V2 warms up without trades, preserves a pending final limit, expires on non-contact", async () => {
		const [row] = await runReplay(fixture(1, 1));
		expect(row).toMatchObject({
			closeAt: first + step,
			settlements: [],
			admission: "APPROVED",
			dueAt: first + 2 * step,
			cash: 10_000,
			reservation: 100,
			grossExposure: 100,
		});
		const input = fixture(1, 2);
		const bars = input.candles[btc]!.map((c, i) =>
			i === 201 ? { ...c, open: 101, low: 101, close: 101, high: 102 } : c,
		);
		const rows = await runReplay({ ...input, candles: { [btc]: bars } });
		expect(rows).toHaveLength(2);
		expect(rows[0]).toEqual(row);
		expect(rows[1]).toMatchObject({
			reservation: 0,
			cash: 10_000,
			grossExposure: 0,
			settlements: [
				{ reason: "LIMIT_NOT_CROSSED", outcome: "EXPIRED", executedAt: null },
			],
		});
	});

	it.each([1, -1])(
		"V2/V3 gap, midnight, double contact and MARKET on the actual next open (sign=%i)",
		async (sign) => {
			const rows = await runReplay(fixture(sign));
			const entry = rows[1]!.settlements[0]!;
			expect(entry).toMatchObject({
				outcome: "FILLED",
				price: rows[0]!.order!.limitPrice,
				executedAt: first + 2 * step,
				parentClose: first + step,
				protection: { extremePrice: 100 + sign * 0.01 },
			});
			expect(rows[1]!.protection?.extremePrice).toBe(100 + sign * 0.08);
			expect(entry.fee).toBeCloseTo(entry.price! / 10_000, 10);
			expect(rows[1]!.dailyPnl).toBe(0);
			expect(rows[3]).toMatchObject({
				settlements: [{ outcome: "CANCELLED", reason: "PRIOR_STOP" }],
				order: { type: "MARKET" },
			});
			const exit = rows[4]!.settlements[0]!;
			expect(exit).toMatchObject({
				clientOrderId: rows[3]!.order!.clientOrderId,
				parentClose: first + 4 * step,
				referencePrice: 100,
				executedAt: first + 4 * step,
				price: 100 * (1 - sign * 0.0002),
			});
			expect(exit.fee).toBeCloseTo((exit.price! * 6) / 10_000, 10);
			expect(rows[4]!.positionQuantity).toBe(0);
		},
	);

	it("V4 admits at the ceiling but prevents the next pocket from settling a rejected order", async () => {
		const input = fixture(1, 2, [btc, eth], 100);
		const rows = await runReplay(input);
		expect(rows.map((row) => row.productId)).toEqual([btc, eth, btc, eth]);
		expect(rows[0]).toMatchObject({ admission: "APPROVED", reservation: 100 });
		expect(rows[1]).toMatchObject({
			admission: "REJECTED",
			reservation: 0,
			dueAt: null,
			rejection: "CONSOLIDATED_GROSS_EXPOSURE_LIMIT",
			grossExposure: 100,
		});
		expect(rows[2]!.positionQuantity).toBe(1);
		expect(rows[3]).toMatchObject({
			settlements: [],
			cash: 10_000,
			positionQuantity: 0,
		});
		const standalone = await runReplay({ ...input, scope: "PRODUCT" });
		expect(standalone[3]).toMatchObject({
			positionQuantity: 1,
			grossExposure: null,
		});
	});

	it("V2 BTC blocks an opposed entry without suppressing the raw signal", async () => {
		const input = fixture(1, 1, [btc, eth]);
		const leader = input.leaderIndicatorsByStart[first]!;
		const rows = await runReplay({
			...input,
			leaderIndicatorsByStart: {
				[first]: { ...leader, emaFast: 98, emaSlow: 100, rsi: 45 },
			},
		});
		expect(rows[0]!.admission).toBe("APPROVED");
		expect(rows[1]).toMatchObject({
			signals: [{ side: "BUY" }],
			order: null,
			admission: "NO_ACTION",
		});
	});

	it("V4 daily loss blocks another pocket, not the reduction, MARKET with no gap", async () => {
		const input = fixture(1, 4, [btc, eth], 20_000, 0.5, 2);
		const bars = input.candles[btc]!;
		const rows = await runReplay({
			...input,
			candles: {
				[btc]: bars.map((c, i) =>
					i === 202 || i === 203
						? {
								...c,
								open: i === 202 ? 100 : 99,
								close: 99,
								low: 98,
								high: 100,
							}
						: c,
				),
				[eth]: bars.map((c, i) =>
					i >= 202 ? { ...c, open: 100, low: 99, high: 101, close: 100.1 } : c,
				),
			},
		});
		expect(rows[4]!.dailyPnl).toBeLessThan(-0.5);
		expect(rows[4]).toMatchObject({
			admission: "APPROVED",
			order: { type: "MARKET", side: "SELL" },
		});
		expect(rows[5]).toMatchObject({
			admission: "REJECTED",
			rejection: "CONSOLIDATED_DAILY_LOSS_LIMIT",
		});
		expect(rows[6]).toMatchObject({
			positionQuantity: 0,
			settlements: [{ referencePrice: 99 }],
		});
		expect(rows[7]!.settlements).toEqual([]);
	});

	it("V5 repeats identically, aborts a broken pocket without hanging its peers", async () => {
		const input = fixture(1, 5, [btc, eth]);
		const rows = await runReplay(input);
		expect(await runReplay(input)).toEqual(rows);
		const snapshots = { ...input.snapshots, [eth]: [] };
		await expect(runReplay({ ...input, snapshots })).rejects.toThrow(
			"INVALID_PREPARED_INDICATORS",
		);
	});
});

describe("P0.6b passive protection at settlement close", () => {
	it("V1 preserves both FILL_PRICE controls and rejects incompatible modes", async () => {
		const input = fixture();
		for (const mode of ["NEXT_OPEN", "PAPER_WAKE"] as const)
			expect(await runReplay(input, mode)).toEqual(
				await runReplay(input, mode, "FILL_PRICE"),
			);
		await expect(
			runReplay(input, "NEXT_OPEN", "SETTLEMENT_CLOSE"),
		).rejects.toThrow("INVALID_BACKTEST_CONFIG");
		await expect(
			runReplay(input, "PAPER_WAKE", "UNKNOWN" as never),
		).rejects.toThrow("INVALID_BACKTEST_CONFIG");
		await expect(
			runReplay({ ...input, warmup: 199 }, "PAPER_WAKE", "SETTLEMENT_CLOSE"),
		).rejects.toThrow("INVALID_BACKTEST_CONFIG");
	});

	it("V1 rejects a displaced or malformed settlement candle", async () => {
		const input = fixture(1, 2);
		for (const patch of [{ start: first + 2 * step }, { high: 99 }]) {
			const candles = {
				[btc]: input.candles[btc]!.map((c, i) =>
					i === 201 ? { ...c, ...patch } : c,
				),
			};
			await expect(
				runReplay({ ...input, candles }, "PAPER_WAKE", "SETTLEMENT_CLOSE"),
			).rejects.toThrow("INVALID_CANDLES");
		}
	});

	it.each([1, -1])(
		"V1/V2 anchors on close with decision ATR, ignoring entry wicks and future bars (sign=%i)",
		async (sign) => {
			const input = fixture(sign, 3);
			const close = 100 + sign;
			const snapshots = {
				[btc]: input.snapshots[btc]!.map((s, i) =>
					i === 201 ? { ...s!, atr: 0.8 } : s,
				),
			};
			const replay = (wide: boolean) => {
				const candles = {
					[btc]: input.candles[btc]!.map((c, i) => {
						if (i === 201)
							return {
								...c,
								close,
								high: wide ? 120 : 101,
								low: wide ? 80 : 99,
							};
						return wide && i === 202
							? { ...c, close: 100, high: 101, low: 99 }
							: c;
					}),
				};
				return runReplay(
					{ ...input, scope: "PRODUCT", candles, snapshots },
					"PAPER_WAKE",
					"SETTLEMENT_CLOSE",
				);
			};
			const rows = await replay(false);
			expect((await replay(true)).slice(0, 2)).toEqual(rows.slice(0, 2));
			const row = rows[1]!;
			const fill = row.settlements[0]!;
			const averagePrice = 100 + sign * 0.01;
			expect(fill).toMatchObject({
				outcome: "FILLED",
				price: 100,
				fee: 0.01,
				executedAt: first + 2 * step,
				protection: {
					enteredAt: first + 2 * step,
					averagePrice,
					extremePrice: close,
				},
			});
			// Tier 2: at decision ATR 0.2 the 25 bps floor binds; ATR 0.8 would loosen the stop.
			expect(fill.protection!.stopLossPrice).toBeCloseTo(
				close * (1 - sign * 0.0025),
				10,
			);
			expect(fill.protection!.takeProfitPrice).toBeCloseTo(
				averagePrice * (1 + sign * 0.0105),
				10,
			);
			expect(row).toMatchObject({
				positionQuantity: sign,
				order: null,
				protection: fill.protection,
			});
		},
	);

	it("V2 clears protection immediately on a full passive reduction", async () => {
		const input = fixture(1, 4);
		const candles = {
			[btc]: input.candles[btc]!.map((c, i) =>
				i === 203 ? { ...c, low: 102 } : c,
			),
		};
		const rows = await runReplay(
			{ ...input, candles },
			"PAPER_WAKE",
			"SETTLEMENT_CLOSE",
		);
		expect(rows[2]!.order).toMatchObject({ type: "LIMIT", side: "SELL" });
		expect(rows[2]!.protection).not.toBeNull();
		expect(rows[3]).toMatchObject({
			positionQuantity: 0,
			protection: null,
			settlements: [{ outcome: "FILLED", quantity: 1, protection: null }],
		});
	});

	it("V2 expires without protection and gives the prior stop precedence on double contact", async () => {
		const input = fixture(1, 4);
		const candles = {
			[btc]: input.candles[btc]!.map((c, i) =>
				i === 201 ? { ...c, open: 101, low: 101, close: 101, high: 102 } : c,
			),
		};
		const expired = await runReplay(
			{ ...input, candles },
			"PAPER_WAKE",
			"SETTLEMENT_CLOSE",
		);
		expect(expired[1]).toMatchObject({
			protection: null,
			positionQuantity: 0,
			settlements: [
				{ outcome: "EXPIRED", reason: "LIMIT_NOT_CROSSED", protection: null },
			],
		});
		const rows = await runReplay(input, "PAPER_WAKE", "SETTLEMENT_CLOSE");
		expect(rows[3]).toMatchObject({
			positionQuantity: 0,
			protection: null,
			settlements: [
				{
					outcome: "CANCELLED",
					reason: "PRIOR_STOP",
					protection: rows[2]!.protection,
				},
				{ outcome: "FILLED", quantity: 1, protection: null },
			],
		});
	});
});

describe("P0.6a MARKET execution at paper wake", () => {
	it("V1 keeps the final LIMIT pending and rejects a hole in the grid", async () => {
		const limit = fixture(1, 1);
		expect(await runReplay(limit, "PAPER_WAKE")).toEqual(
			await runReplay(limit),
		);
		const input = fixture();
		const candles = { [btc]: input.candles[btc]!.filter((_, i) => i !== 203) };
		await expect(
			runReplay({ ...input, candles }, "PAPER_WAKE"),
		).rejects.toThrow("INVALID_CANDLES");
	});

	it.each([1, -1])(
		"V1/V2/V3 cancels before a unique final MARKET and publishes net equity (sign=%i)",
		async (sign) => {
			const input = fixture(sign, 4);
			const control = await runReplay(input);
			expect(control).toEqual(await runReplay(input, "NEXT_OPEN"));
			const mirror = await runReplay(input, "PAPER_WAKE");
			expect(mirror.slice(0, 3)).toEqual(control.slice(0, 3));
			const midnight = mirror[1]!;
			expect(midnight).toMatchObject({
				closeAt: Date.UTC(2026, 11, 1),
				dailyPnl: 0,
			});
			const pending = control[3]!;
			expect(pending).toMatchObject({
				positionQuantity: sign,
				settlements: [{ outcome: "CANCELLED", reason: "PRIOR_STOP" }],
			});
			expect(pending.protection).not.toBeNull();
			const row = mirror[3]!;
			const referencePrice = 100 + sign * 2;
			const price = referencePrice * (1 - sign * 0.0002);
			const fee = price * 0.0006;
			const executedAt = first + 4 * step + 1;
			expect(row.order).toEqual(pending.order);
			expect(row).toMatchObject({
				admission: "APPROVED",
				rejection: null,
				order: { type: "MARKET", side: sign > 0 ? "SELL" : "BUY", quantity: 1 },
				settlements: [
					pending.settlements[0],
					{
						clientOrderId: pending.order!.clientOrderId,
						parentClose: first + 4 * step,
						outcome: "FILLED",
						referencePrice,
						executedAt,
						quantity: 1,
						protection: null,
					},
				],
				lastTradeAt: executedAt,
				protection: null,
				positionQuantity: 0,
				averagePrice: 0,
				reservation: 0,
				dueAt: null,
				grossExposure: 0,
			});
			expect(row.settlements[1]!.price).toBeCloseTo(price, 10);
			expect(row.settlements[1]!.fee).toBeCloseTo(fee, 10);
			const cash = pending.cash + sign * price - fee;
			expect(row.cash).toBeCloseTo(cash, 10);
			expect(row.equity).toBe(row.cash);
			expect(row.realizedPnl).toBeCloseTo(cash - input.initialCapital, 9);
			expect(row.dailyPnl).toBeCloseTo(cash - midnight.equity, 9);

			// A gap or no gap on the next bar cannot change the closed prefix.
			const full = fixture(sign);
			for (const open of [100, referencePrice]) {
				const candles = {
					[btc]: full.candles[btc]!.map((c, i) =>
						i === 204 ? { ...c, open, low: 97, high: 103 } : c,
					),
				};
				const rows = await runReplay({ ...full, candles }, "PAPER_WAKE");
				expect(rows.slice(0, 4)).toEqual(mirror);
				expect(rows[4]).toMatchObject({
					settlements: [],
					cash: row.cash,
					lastTradeAt: executedAt,
					positionQuantity: 0,
				});
			}
		},
	);

	it.each(["local", "consolidated"])(
		"V2 no reservation or fill after %s veto",
		async (source) => {
			const local = source === "local";
			const input = fixture(1, 2, [btc], local ? 20_000 : 99);
			const risk = { ...input.risk, maxGrossExposure: local ? 99 : 20_000 };
			const rows = await runReplay({ ...input, risk }, "PAPER_WAKE");
			expect(rows[0]).toMatchObject({
				admission: "REJECTED",
				rejection: local
					? "GROSS_EXPOSURE_LIMIT"
					: "CONSOLIDATED_GROSS_EXPOSURE_LIMIT",
				reservation: 0,
				dueAt: null,
			});
			for (const row of rows)
				expect(row).toMatchObject({
					settlements: [],
					cash: 10_000,
					positionQuantity: 0,
					lastTradeAt: null,
					grossExposure: 0,
				});
		},
	);

	it("V3 publishes released exposure before the next pocket requests entry", async () => {
		const input = fixture(1, 4, [btc, eth], 150, 1000, 3);
		const candles = {
			...input.candles,
			[eth]: input.candles[eth]!.map((c, i) =>
				i >= 202
					? { ...c, open: 100, close: 100.1, low: 99.9, high: 100.2 }
					: c,
			),
		};
		const control = await runReplay({ ...input, candles });
		const mirror = await runReplay({ ...input, candles }, "PAPER_WAKE");
		expect(control[7]).toMatchObject({
			rejection: "CONSOLIDATED_GROSS_EXPOSURE_LIMIT",
		});
		expect(mirror[6]).toMatchObject({
			productId: btc,
			positionQuantity: 0,
			grossExposure: 0,
		});
		expect(mirror[7]).toMatchObject({
			productId: eth,
			admission: "APPROVED",
			order: { type: "LIMIT" },
			grossExposure: 100.1,
		});
	});

	it("V1 rejects a non-A0 warmup instead of falling back", async () => {
		await expect(
			runReplay({ ...fixture(), warmup: 199 }, "PAPER_WAKE"),
		).rejects.toThrow("INVALID_BACKTEST_CONFIG");
	});

	it("V3 PRODUCT re-entry uses the actual fill clock, not the decision clock", async () => {
		const input: ParityRun = { ...fixture(1, 8, [eth]), scope: "PRODUCT" };
		const control = await runReplay(input);
		const mirror = await runReplay(input, "PAPER_WAKE");
		const decision = first + 4 * step;
		expect(control[4]!.lastTradeAt).toBe(decision);
		expect(mirror[3]!.lastTradeAt).toBe(decision + 1);
		expect(control[6]).toMatchObject({
			admission: "APPROVED",
			order: { type: "LIMIT", side: "BUY" },
		});
		expect(mirror[6]).toMatchObject({
			signals: control[6]!.signals,
			admission: "NO_ACTION",
			order: null,
			lastTradeAt: decision + 1,
		});
		expect(mirror[7]).toMatchObject({
			admission: "APPROVED",
			order: { type: "LIMIT", side: "BUY" },
		});
		const index = input.warmup + 6;
		const triggeredAt = mirror[6]!.closeAt;
		const signals = mirror[6]!.signals.map((signal) => {
			if (signal.side !== "BUY") throw new Error("UNEXPECTED_ENTRY_SIDE");
			return { ...signal, side: signal.side as "BUY", productId: eth };
		});
		expect(signals).toHaveLength(1);
		const common = {
			productId: eth,
			timeframeMs: step,
			triggeredAt,
			riskCooldownMs: step,
			candles: input.candles[eth]!.slice(index + 1 - 200, index + 1),
			indicators: input.snapshots[eth]![index]!,
			previousIndicators: input.snapshots[eth]![index - 1]!,
			leaderIndicators: input.leaderIndicatorsByStart[triggeredAt - step]!,
			signals,
		};
		for (const elapsed of [899_999, 900_000, 900_001]) {
			const filtered = filterPaperEntrySignals({
				...common,
				lastTradeAt: triggeredAt - elapsed,
			});
			expect(filtered.map((entry) => entry.signal)).toEqual(
				elapsed < 900_000 ? [] : signals,
			);
		}
	});
});
