import { type Candle, createSignal, ok } from "@dodash/domain";
import {
	DEFAULT_INDICATOR_CONFIG,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import { describe, expect, it } from "vitest";
import type { ParityRun } from "../scripts/parity-input.js";
import { runReplay } from "../scripts/parity-replay.js";

const btc = "BTC-USD";
const eth = "ETH-USD";
const first = Date.UTC(2026, 11, 1, 12);
const step = 300_000;
const warmup = 200;

// A bearish BTC snapshot would veto each ETH buy. Keep ETH flat until the
// selected probe so neither cooldown nor a prior fill can mask that veto.
function fixture(probe: number): ParityRun {
	const history = (direction: number): Candle[] =>
		Array.from({ length: warmup + 5 }, (_, i) => {
			const offset = i - warmup;
			const price = 100 + (direction * offset) / 100;
			return {
				start: first + offset * step,
				open: price,
				close: price,
				low: price - 0.1,
				high: price + 0.1,
				volume: 100,
			};
		});
	const leader = history(-1);
	const follower = history(1);
	// Short entry fills, profit-taking limit, then both the limit and stop touch.
	Object.assign(leader[warmup + 1]!, {
		open: 100.1,
		close: 99.92,
		low: 99.8,
		high: 100.2,
	});
	Object.assign(leader[warmup + 2]!, {
		open: 100,
		close: 98,
		low: 98,
		high: 100,
	});
	Object.assign(leader[warmup + 3]!, {
		open: 98,
		close: 98,
		low: 97,
		high: 103,
	});
	const prepare = (bars: Candle[], direction: number) =>
		bars.map((candle, i): IndicatorSnapshot | null =>
			i < warmup - 1
				? null
				: {
						snapshotId: `${direction}:${i}`,
						candleClosedAt: candle.start,
						rsi: direction < 0 ? 45 : 50,
						emaFast: 100 + direction * 0.1,
						emaSlow: 100,
						macd: direction,
						atr: 0.2,
						historicalVolatility: 0,
						momentum: direction,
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
	const snapshots = { [btc]: prepare(leader, -1), [eth]: prepare(follower, 1) };
	const portfolioRisk = { maxGrossExposure: 20_000, maxDailyLoss: 1_000 };
	return {
		scope: "PORTFOLIO",
		products: [btc, eth],
		intervalMs: step,
		warmup,
		candles: { [btc]: leader, [eth]: follower },
		snapshots,
		leaderIndicatorsByStart: Object.fromEntries(
			snapshots[btc].flatMap((s) => (s ? [[s.candleClosedAt, s]] : [])),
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
			candleLimit: warmup,
		},
		risk: {
			...portfolioRisk,
			maxOrderNotional: 2500,
			maxPositionNotional: 10_000,
			cooldownMs: step,
			stopLossBps: 50,
			takeProfitBps: 150,
			atrStopLossMultiple: 1.8,
			atrTakeProfitMultiple: 3.5,
		},
		portfolioRisk,
		strategies: {
			ids: ["ema-cross"],
			get: () => undefined,
			evaluateAll({ productId, candles }) {
				const start = candles.at(-1)!.start;
				const enter = start === first + (productId === btc ? 0 : probe * step);
				const signal = createSignal({
					strategyId: "ema-cross",
					productId,
					side: !enter ? "HOLD" : productId === btc ? "SELL" : "BUY",
					reasonCode: "LEADER_TEST",
					confidence: enter ? 1 : 0,
					suggestedSize: enter ? 1 : 0,
				});
				if (!signal.ok) throw Error("INVALID_SIGNAL");
				return ok([signal.value]);
			},
		},
	};
}

const replay = (input: ParityRun) =>
	runReplay(
		input,
		"PAPER_WAKE",
		"SETTLEMENT_CLOSE",
		"PREVIOUS_MARK",
		"STOP_FIRST",
	);

const admitted = {
	productId: eth,
	signals: [{ side: "BUY" }],
	admission: "APPROVED",
	order: { side: "BUY" },
};
const blocked = {
	productId: eth,
	signals: [{ side: "BUY" }],
	admission: "NO_ACTION",
	order: null,
};

describe("P0.6e V3 / PS3 synchronized BTC leader", () => {
	it("withholds a pending BTC cycle even when it evaluated a SELL", async () => {
		const [leader, follower] = await replay(fixture(0));
		expect(leader).toMatchObject({
			productId: btc,
			signals: [{ side: "SELL" }],
			dueAt: first + 2 * step,
		});
		expect(follower).toMatchObject(admitted);
	});

	it("withholds BTC on the stop close but keeps the individual external leader", async () => {
		const input = fixture(3);
		const rows = await replay(input);
		expect(rows[6]).toMatchObject({
			productId: btc,
			signals: [],
			settlements: [{ reason: "PRIOR_STOP" }, { outcome: "FILLED" }],
		});
		expect(rows[7]).toMatchObject({ ...admitted, closeAt: rows[6]!.closeAt });
		const individual = await replay({ ...input, scope: "PRODUCT" });
		expect(individual[7]).toMatchObject(blocked);
	});

	it("never borrows the next BTC publication for an earlier follower slot", async () => {
		const rows = await replay({ ...fixture(4), products: [eth, btc] });
		expect(rows[8]).toMatchObject(admitted);
		expect(rows[9]).toMatchObject({
			productId: btc,
			signals: [{ side: "HOLD" }],
		});
	});

	it("publishes BTC again on the next HOLD without consulting the external series", async () => {
		const rows = await replay({
			...fixture(4),
			get leaderIndicatorsByStart(): never {
				throw Error("UNEXPECTED_EXTERNAL_LEADER");
			},
		});
		expect(rows[6]!.settlements[0]?.reason).toBe("PRIOR_STOP");
		expect(rows[8]).toMatchObject({
			productId: btc,
			admission: "NO_ACTION",
			signals: [{ side: "HOLD" }],
		});
		expect(rows[9]).toMatchObject(blocked);
	});
});
