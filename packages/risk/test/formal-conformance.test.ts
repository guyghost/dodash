import {
  createOrderIntent,
  createProductId,
  type OrderIntent,
  type OrderSide,
} from "@dodash/domain";
import { describe, expect, it } from "vitest";

import oracle from "../../../models/formal/oracle-vectors.json";
import {
  checkRisk,
  type RiskConfig,
  type RiskSnapshot,
} from "../src/index.js";
import { isPositionReducingOrder } from "../src/risk.js";

const productResult = createProductId("BTC-USD");
if (!productResult.ok) {
  throw new Error("Invalid BTC-USD fixture");
}
const btcUsd = productResult.value;

const buildIntent = (side: OrderSide, quantity: number): OrderIntent => {
  const res = createOrderIntent({
    clientOrderId: "formal-order-1",
    decisionId: "formal-decision-1",
    strategyIds: ["formal-spec"],
    productId: btcUsd,
    side,
    type: "MARKET",
    quantity,
    limitPrice: null,
  });
  if (!res.ok) {
    throw new Error(`Invalid formal order intent fixture: ${res.error.code}`);
  }
  return res.value;
};

describe("Lean 4 formal oracle conformance — checkRisk", () => {
  it("exposes a non-empty risk corpus from the pinned Lean 4 toolchain", () => {
    expect(oracle.schemaVersion).toBe(1);
    expect(oracle.riskVectors.length).toBeGreaterThanOrEqual(19);
  });

  for (const vector of oracle.riskVectors) {
    it(`matches Lean 4 decision: ${vector.id}`, () => {
      const intent = buildIntent(
        vector.intent.side as OrderSide,
        vector.intent.quantity,
      );
      const snapshot: RiskSnapshot = {
        marketPrice: vector.snapshot.marketPrice,
        currentPositionQuantity: vector.snapshot.currentPositionQuantity,
        otherExposureNotional: vector.snapshot.otherExposureNotional,
        dailyPnl: vector.snapshot.dailyPnl,
        lastTradeAt: vector.snapshot.lastTradeAt,
        now: vector.snapshot.now,
        killSwitchActive: vector.snapshot.killSwitchActive,
        ...(vector.snapshot.atr !== null ? { atr: vector.snapshot.atr } : {}),
      };
      const config: RiskConfig = {
        maxOrderNotional: vector.config.maxOrderNotional,
        maxPositionNotional: vector.config.maxPositionNotional,
        maxGrossExposure: vector.config.maxGrossExposure,
        maxDailyLoss: vector.config.maxDailyLoss,
        cooldownMs: vector.config.cooldownMs,
        stopLossBps: vector.config.stopLossBps,
        takeProfitBps: vector.config.takeProfitBps,
        allowShort: vector.config.allowShort,
        ...(vector.config.atrStopLossMultipleBps !== null
          ? {
              atrStopLossMultiple:
                vector.config.atrStopLossMultipleBps / 10_000,
            }
          : {}),
        ...(vector.config.atrTakeProfitMultipleBps !== null
          ? {
              atrTakeProfitMultiple:
                vector.config.atrTakeProfitMultipleBps / 10_000,
            }
          : {}),
      };

      const actual = checkRisk(intent, snapshot, config);

      if (!vector.expected.ok) {
        expect(actual.ok).toBe(false);
        if (!actual.ok) {
          expect(actual.error.code).toBe(vector.expected.errorCode);
        }
        return;
      }

      expect(actual.ok).toBe(true);
      if (!actual.ok) return;

      if (vector.expected.status === "REJECTED") {
        expect(actual.value).toEqual({
          status: "REJECTED",
          reasonCode: vector.expected.reasonCode,
        });
        return;
      }

      expect(actual.value.status).toBe("APPROVED");
      if (actual.value.status !== "APPROVED") return;

      expect(actual.value.projectedPositionNotional).toBe(
        vector.expected.projectedPositionNotional,
      );
      expect(actual.value.projectedGrossExposure).toBe(
        vector.expected.projectedGrossExposure,
      );
      expect(vector.expected.stopLossPriceScaled).toBeTypeOf("number");
      expect(vector.expected.takeProfitPriceScaled).toBeTypeOf("number");
      if (
        vector.expected.stopLossPriceScaled === undefined ||
        vector.expected.takeProfitPriceScaled === undefined
      ) {
        return;
      }
      expect(actual.value.stopLossPrice * 10_000).toBeCloseTo(
        vector.expected.stopLossPriceScaled,
        9,
      );
      expect(actual.value.takeProfitPrice * 10_000).toBeCloseTo(
        vector.expected.takeProfitPriceScaled,
        9,
      );
    });
  }

  it("satisfies Lean-proven safety theorems across 250 deterministic property samples", () => {
    let seed = 0x5eed_2026;
    const nextRand = (): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 0x1_0000_0000;
    };

    for (let sample = 0; sample < 250; sample += 1) {
      const side: OrderSide = nextRand() < 0.5 ? "BUY" : "SELL";
      const quantity = Math.max(1, Math.floor(nextRand() * 25));
      const intent = buildIntent(side, quantity);

      const now = 500_000;
      const hasLastTrade = nextRand() < 0.7;
      const lastTradeAt = hasLastTrade
        ? now - Math.floor(nextRand() * 120_000)
        : null;
      const useAtr = nextRand() < 0.4;

      const snapshot: RiskSnapshot = {
        marketPrice: Math.max(10, Math.floor(nextRand() * 5_000)),
        currentPositionQuantity: Math.floor(nextRand() * 40) - 10,
        otherExposureNotional: Math.floor(nextRand() * 20_000),
        dailyPnl: Math.floor(nextRand() * 4_000) - 2_000,
        lastTradeAt,
        now,
        killSwitchActive: nextRand() < 0.15,
        ...(useAtr ? { atr: Math.max(1, Math.floor(nextRand() * 1_000)) } : {}),
      };

      const config: RiskConfig = {
        maxOrderNotional: 25_000,
        maxPositionNotional: 60_000,
        maxGrossExposure: 90_000,
        maxDailyLoss: 1_000,
        cooldownMs: 30_000,
        stopLossBps: 150,
        takeProfitBps: 350,
        allowShort: nextRand() < 0.25,
        ...(useAtr
          ? { atrStopLossMultiple: 2, atrTakeProfitMultiple: 4 }
          : {}),
      };

      const res = checkRisk(intent, snapshot, config);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;

      if (snapshot.killSwitchActive) {
        expect(res.value).toEqual({
          status: "REJECTED",
          reasonCode: "KILL_SWITCH_ACTIVE",
        });
        continue;
      }

      const signedQty = side === "BUY" ? quantity : -quantity;
      const projectedQty = snapshot.currentPositionQuantity + signedQty;
      if (!config.allowShort && projectedQty < -1e-12) {
        expect(res.value.status).toBe("REJECTED");
      }

      if (res.value.status === "APPROVED") {
        const reducing = isPositionReducingOrder(
          intent,
          snapshot.currentPositionQuantity,
        );
        if (!reducing) {
          expect(snapshot.dailyPnl).toBeGreaterThan(-config.maxDailyLoss);
          if (snapshot.lastTradeAt !== null) {
            expect(snapshot.now - snapshot.lastTradeAt).toBeGreaterThanOrEqual(
              config.cooldownMs,
            );
          }
          expect(quantity * snapshot.marketPrice).toBeLessThanOrEqual(
            config.maxOrderNotional,
          );
          expect(res.value.projectedPositionNotional).toBeLessThanOrEqual(
            config.maxPositionNotional,
          );
          expect(res.value.projectedGrossExposure).toBeLessThanOrEqual(
            config.maxGrossExposure,
          );
        }

        if (side === "BUY") {
          expect(res.value.stopLossPrice).toBeGreaterThan(0);
          expect(res.value.stopLossPrice).toBeLessThan(snapshot.marketPrice);
          expect(res.value.takeProfitPrice).toBeGreaterThan(
            snapshot.marketPrice,
          );
        } else {
          expect(res.value.stopLossPrice).toBeGreaterThan(snapshot.marketPrice);
        }
      }
    }
  });
});
