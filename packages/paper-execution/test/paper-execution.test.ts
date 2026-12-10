import {
  createOrderIntent,
  createProductId,
  type OrderIntent,
  type OrderSide,
  type OrderType,
} from "@dodash/domain";
import { describe, expect, it } from "vitest";

import { executePaperOrder, type PaperPortfolio } from "../src/index.js";

const productId = createProductId("BTC-USD");
if (!productId.ok) throw new Error("invalid fixture product");

const makeIntent = (overrides: {
  clientOrderId?: string;
  side: OrderSide;
  type?: OrderType;
  quantity: number;
  limitPrice?: number | null;
}): OrderIntent => {
  const intent = createOrderIntent({
    clientOrderId: overrides.clientOrderId ?? "paper-order-1",
    decisionId: "decision-1",
    strategyIds: ["ema-cross"],
    productId: productId.value,
    side: overrides.side,
    type: overrides.type ?? "MARKET",
    quantity: overrides.quantity,
    limitPrice: overrides.limitPrice ?? null,
  });
  if (!intent.ok) throw new Error("invalid fixture intent");
  return intent.value;
};

describe("executePaperOrder", () => {
  describe("spot execution (long open, add, partial close, full close)", () => {
    it("buys deterministically with configured fees and slippage", () => {
      const intent = makeIntent({ side: "BUY", quantity: 2 });
      const portfolio: PaperPortfolio = {
        cash: 1_000,
        positionQuantity: 0,
        averagePrice: 0,
      };

      const result = executePaperOrder(portfolio, intent, 100, 1, {
        feeBps: 10,
        slippageBps: 20,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.trade.fill.price).toBeCloseTo(100.2);
      expect(result.value.portfolio.positionQuantity).toBe(2);
      expect(result.value.portfolio.cash).toBeCloseTo(799.3996);
      expect(result.value.portfolio.averagePrice).toBeCloseTo(
        (2 * 100.2 + 2 * 100.2 * 0.001) / 2,
      );
      expect(result.value.trade.closedQuantity).toBe(0);
      expect(result.value.trade.realizedPnl).toBe(0);
    });

    it("handles partial and full spot closes while preserving averagePrice on partial close", () => {
      const flat: PaperPortfolio = { cash: 1_000, positionQuantity: 0, averagePrice: 0 };
      const config = { feeBps: 100, slippageBps: 0 };

      const bought = executePaperOrder(flat, makeIntent({ side: "BUY", quantity: 4 }), 100, 1, config);
      expect(bought.ok).toBe(true);
      if (!bought.ok) return;
      expect(bought.value.portfolio.averagePrice).toBeCloseTo(101);

      const partialSell = executePaperOrder(
        bought.value.portfolio,
        makeIntent({ clientOrderId: "sell-1", side: "SELL", quantity: 1 }),
        110,
        2,
        config,
      );
      expect(partialSell.ok).toBe(true);
      if (!partialSell.ok) return;
      expect(partialSell.value.portfolio.positionQuantity).toBe(3);
      expect(partialSell.value.portfolio.averagePrice).toBeCloseTo(101);
      expect(partialSell.value.trade.closedQuantity).toBe(1);
      expect(partialSell.value.trade.realizedPnl).toBeCloseTo((110 - 101) * 1 - 1.1);

      const finalSell = executePaperOrder(
        partialSell.value.portfolio,
        makeIntent({ clientOrderId: "sell-2", side: "SELL", quantity: 3 }),
        120,
        3,
        config,
      );
      expect(finalSell.ok).toBe(true);
      if (!finalSell.ok) return;
      expect(finalSell.value.portfolio.positionQuantity).toBe(0);
      expect(finalSell.value.portfolio.averagePrice).toBe(0);
      expect(finalSell.value.trade.closedQuantity).toBe(3);

      const totalRealized =
        partialSell.value.trade.realizedPnl + finalSell.value.trade.realizedPnl;
      expect(totalRealized).toBeCloseTo(finalSell.value.portfolio.cash - flat.cash);
    });
  });

  describe("LIMIT orders", () => {
    it("fills LIMIT orders at limitPrice with zero slippage and makerFeeBps", () => {
      const intent = makeIntent({
        clientOrderId: "paper-order-limit-1",
        side: "BUY",
        type: "LIMIT",
        quantity: 2,
        limitPrice: 99,
      });
      const portfolio: PaperPortfolio = {
        cash: 1_000,
        positionQuantity: 0,
        averagePrice: 0,
      };

      const result = executePaperOrder(portfolio, intent, 100, 1, {
        feeBps: 10,
        slippageBps: 20,
        makerFeeBps: 2,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.trade.fill.price).toBe(99);
      expect(result.value.trade.fill.fee).toBeCloseTo(99 * 2 * 0.0002);
      expect(result.value.portfolio.cash).toBeCloseTo(1_000 - 198 - 99 * 2 * 0.0002);
    });

    it("falls back to feeBps on LIMIT orders when makerFeeBps is omitted", () => {
      const intent = makeIntent({
        clientOrderId: "paper-order-limit-fallback",
        side: "SELL",
        type: "LIMIT",
        quantity: 2,
        limitPrice: 105,
      });
      const portfolio: PaperPortfolio = {
        cash: 500,
        positionQuantity: 2,
        averagePrice: 100,
      };

      const result = executePaperOrder(portfolio, intent, 100, 1, {
        feeBps: 25,
        slippageBps: 50,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const expectedFee = 105 * 2 * 0.0025;
      expect(result.value.trade.fill.price).toBe(105);
      expect(result.value.trade.fill.fee).toBeCloseTo(expectedFee);
      expect(result.value.trade.realizedPnl).toBeCloseTo((105 - 100) * 2 - expectedFee);
      expect(result.value.portfolio.cash).toBeCloseTo(500 + 210 - expectedFee);
    });
  });

  describe("short selling & margin checks", () => {
    it("opens and covers a short position with profit when allowShort is true and rejects otherwise", () => {
      const sellIntent = makeIntent({ clientOrderId: "paper-short-open", side: "SELL", quantity: 2 });
      const buyCoverIntent = makeIntent({ clientOrderId: "paper-short-close", side: "BUY", quantity: 2 });
      const flat: PaperPortfolio = { cash: 1_000, positionQuantity: 0, averagePrice: 0 };

      // Blocked by default when allowShort is omitted/false
      expect(
        executePaperOrder(flat, sellIntent, 100, 1, {
          feeBps: 10,
          slippageBps: 0,
        }),
      ).toEqual({ ok: false, error: { code: "INSUFFICIENT_POSITION" } });

      // Blocked when cash cannot cover margin of opening short
      expect(
        executePaperOrder({ cash: 50, positionQuantity: 0, averagePrice: 0 }, sellIntent, 100, 1, {
          feeBps: 10,
          slippageBps: 0,
          allowShort: true,
        }),
      ).toEqual({ ok: false, error: { code: "INSUFFICIENT_CASH" } });

      // Opens short when allowShort is true
      const opened = executePaperOrder(flat, sellIntent, 100, 1, {
        feeBps: 10,
        slippageBps: 0,
        allowShort: true,
      });
      expect(opened.ok).toBe(true);
      if (!opened.ok) return;
      expect(opened.value.portfolio.positionQuantity).toBe(-2);
      // Net entry price after fees: (2 * 100 - 0.20) / 2 = 99.90
      expect(opened.value.portfolio.averagePrice).toBeCloseTo(99.9);

      // Covers short at lower price -> positive realized PnL exact == Δcash (INV-AR6)
      const covered = executePaperOrder(opened.value.portfolio, buyCoverIntent, 95, 2, {
        feeBps: 10,
        slippageBps: 0,
        allowShort: true,
      });
      expect(covered.ok).toBe(true);
      if (!covered.ok) return;
      expect(covered.value.portfolio.positionQuantity).toBe(0);
      expect(covered.value.portfolio.averagePrice).toBe(0);
      expect(covered.value.trade.closedQuantity).toBe(2);
      const entryFee = 100 * 2 * 0.001;
      const exitFee = 95 * 2 * 0.001;
      expect(covered.value.trade.realizedPnl).toBeCloseTo(10 - entryFee - exitFee);
      expect(covered.value.trade.realizedPnl).toBeCloseTo(
        covered.value.portfolio.cash - flat.cash,
      );
    });

    it("covers a short position at a loss with exact realizedPnl == Δcash", () => {
      const flat: PaperPortfolio = { cash: 1_000, positionQuantity: 0, averagePrice: 0 };
      const config = { feeBps: 10, slippageBps: 0, allowShort: true };

      const opened = executePaperOrder(flat, makeIntent({ side: "SELL", quantity: 2 }), 100, 1, config);
      expect(opened.ok).toBe(true);
      if (!opened.ok) return;

      const coveredLoss = executePaperOrder(
        opened.value.portfolio,
        makeIntent({ clientOrderId: "short-loss-cover", side: "BUY", quantity: 2 }),
        115,
        2,
        config,
      );
      expect(coveredLoss.ok).toBe(true);
      if (!coveredLoss.ok) return;
      const entryFee = 100 * 2 * 0.001;
      const exitFee = 115 * 2 * 0.001;
      expect(coveredLoss.value.portfolio.positionQuantity).toBe(0);
      expect(coveredLoss.value.portfolio.averagePrice).toBe(0);
      expect(coveredLoss.value.trade.realizedPnl).toBeCloseTo(-30 - entryFee - exitFee);
      expect(coveredLoss.value.trade.realizedPnl).toBeCloseTo(
        coveredLoss.value.portfolio.cash - flat.cash,
      );
    });

    it("enforces 2x short collateral check (freeCashForShort) when adding to an existing short", () => {
      const flat: PaperPortfolio = { cash: 1_000, positionQuantity: 0, averagePrice: 0 };
      const config = { feeBps: 10, slippageBps: 0, allowShort: true };

      const opened = executePaperOrder(flat, makeIntent({ side: "SELL", quantity: 2 }), 100, 1, config);
      expect(opened.ok).toBe(true);
      if (!opened.ok) return;

      // portfolio.cash is 1_199.80, existing short is -2 @ 100 -> freeCashForShort = 1_199.80 - 2*2*100 = 799.80.
      // Adding 9 more @ 100 (900 + fee) must be rejected as INSUFFICIENT_CASH (INV-AR8).
      expect(
        executePaperOrder(
          opened.value.portfolio,
          makeIntent({ clientOrderId: "over-short", side: "SELL", quantity: 9 }),
          100,
          2,
          config,
        ),
      ).toEqual({ ok: false, error: { code: "INSUFFICIENT_CASH" } });

      // Adding 7 more @ 100 (700 + 0.70 <= 799.80) succeeds.
      const added = executePaperOrder(
        opened.value.portfolio,
        makeIntent({ clientOrderId: "valid-short-add", side: "SELL", quantity: 7 }),
        100,
        3,
        config,
      );
      expect(added.ok).toBe(true);
      if (!added.ok) return;
      expect(added.value.portfolio.positionQuantity).toBe(-9);
    });

    it("clamps cash to 0 at liquidation floor while recording full negative realizedPnl on massive short loss", () => {
      const buyCoverIntent = makeIntent({ clientOrderId: "stressed-cover", side: "BUY", quantity: 2 });
      const stressedCover = executePaperOrder(
        { cash: 150, positionQuantity: -2, averagePrice: 100 },
        buyCoverIntent,
        200,
        3,
        { feeBps: 10, slippageBps: 0, allowShort: true },
      );

      expect(stressedCover.ok).toBe(true);
      if (!stressedCover.ok) return;
      const fee = 200 * 2 * 0.001;
      expect(stressedCover.value.portfolio.positionQuantity).toBe(0);
      expect(stressedCover.value.portfolio.averagePrice).toBe(0);
      // rawCash = 150 - (400 + 0.4) = -250.4 -> clamped to 0 by non-negative cash invariant
      expect(stressedCover.value.portfolio.cash).toBe(0);
      // Full negative realized PnL is still preserved on the trade
      expect(stressedCover.value.trade.closedQuantity).toBe(2);
      expect(stressedCover.value.trade.realizedPnl).toBeCloseTo((100 - 200) * 2 - fee);
    });
  });

  describe("position flips (LONG -> SHORT and SHORT -> LONG in one order)", () => {
    it("splits fee proportionally between closeFee and openFee on LONG -> SHORT flip", () => {
      const flat: PaperPortfolio = { cash: 1_000, positionQuantity: 0, averagePrice: 0 };
      const config = { feeBps: 100, slippageBps: 0, allowShort: true };

      // 1. Open LONG 2 @ 100 (fee = 2, avgPrice = 101, cash = 798)
      const longOpen = executePaperOrder(
        flat,
        makeIntent({ clientOrderId: "long-open", side: "BUY", quantity: 2 }),
        100,
        1,
        config,
      );
      expect(longOpen.ok).toBe(true);
      if (!longOpen.ok) return;

      // 2. Flip LONG 2 -> SHORT 3 with SELL 5 @ 110 (total fee = 5.5)
      // closeFee = 5.5 * (2 / 5) = 2.2, openFee = 3.3
      const flipped = executePaperOrder(
        longOpen.value.portfolio,
        makeIntent({ clientOrderId: "flip-to-short", side: "SELL", quantity: 5 }),
        110,
        2,
        config,
      );
      expect(flipped.ok).toBe(true);
      if (!flipped.ok) return;
      expect(flipped.value.portfolio.positionQuantity).toBe(-3);
      expect(flipped.value.trade.closedQuantity).toBe(2);
      expect(flipped.value.trade.fill.fee).toBeCloseTo(5.5);
      // realizedPnl = (110 - 101) * 2 - 2.2 = 15.8
      expect(flipped.value.trade.realizedPnl).toBeCloseTo(15.8);
      // new short averagePrice = (3 * 110 - 3.3) / 3 = 108.9
      expect(flipped.value.portfolio.averagePrice).toBeCloseTo(108.9);

      // 3. Cover remaining SHORT 3 @ 105 (fee = 3.15)
      const covered = executePaperOrder(
        flipped.value.portfolio,
        makeIntent({ clientOrderId: "cover-short", side: "BUY", quantity: 3 }),
        105,
        3,
        config,
      );
      expect(covered.ok).toBe(true);
      if (!covered.ok) return;
      expect(covered.value.portfolio.positionQuantity).toBe(0);
      expect(covered.value.portfolio.averagePrice).toBe(0);
      // Cumulative realizedPnl across both closes must equal exact Δcash
      const totalRealized =
        flipped.value.trade.realizedPnl + covered.value.trade.realizedPnl;
      expect(totalRealized).toBeCloseTo(covered.value.portfolio.cash - flat.cash);
    });

    it("splits fee proportionally between closeFee and openFee on SHORT -> LONG flip", () => {
      const flat: PaperPortfolio = { cash: 1_000, positionQuantity: 0, averagePrice: 0 };
      const config = { feeBps: 100, slippageBps: 0, allowShort: true };

      // 1. Open SHORT 2 @ 100 (fee = 2, avgPrice = 99, cash = 1198)
      const shortOpen = executePaperOrder(
        flat,
        makeIntent({ clientOrderId: "short-open", side: "SELL", quantity: 2 }),
        100,
        1,
        config,
      );
      expect(shortOpen.ok).toBe(true);
      if (!shortOpen.ok) return;

      // 2. Flip SHORT 2 -> LONG 3 with BUY 5 @ 90 (total fee = 4.5)
      // closeFee = 4.5 * (2 / 5) = 1.8, openFee = 2.7
      const flipped = executePaperOrder(
        shortOpen.value.portfolio,
        makeIntent({ clientOrderId: "flip-to-long", side: "BUY", quantity: 5 }),
        90,
        2,
        config,
      );
      expect(flipped.ok).toBe(true);
      if (!flipped.ok) return;
      expect(flipped.value.portfolio.positionQuantity).toBe(3);
      expect(flipped.value.trade.closedQuantity).toBe(2);
      expect(flipped.value.trade.fill.fee).toBeCloseTo(4.5);
      // realizedPnl = (99 - 90) * 2 - 1.8 = 16.2
      expect(flipped.value.trade.realizedPnl).toBeCloseTo(16.2);
      // new long averagePrice = (3 * 90 + 2.7) / 3 = 90.9
      expect(flipped.value.portfolio.averagePrice).toBeCloseTo(90.9);

      // 3. Close remaining LONG 3 @ 95 (fee = 2.85)
      const closed = executePaperOrder(
        flipped.value.portfolio,
        makeIntent({ clientOrderId: "close-long", side: "SELL", quantity: 3 }),
        95,
        3,
        config,
      );
      expect(closed.ok).toBe(true);
      if (!closed.ok) return;
      expect(closed.value.portfolio.positionQuantity).toBe(0);
      expect(closed.value.portfolio.averagePrice).toBe(0);
      // Cumulative realizedPnl across both closes must equal exact Δcash
      const totalRealized =
        flipped.value.trade.realizedPnl + closed.value.trade.realizedPnl;
      expect(totalRealized).toBeCloseTo(closed.value.portfolio.cash - flat.cash);
    });
  });

  describe("validation & error handling", () => {
    const flat: PaperPortfolio = { cash: 1_000, positionQuantity: 0, averagePrice: 0 };
    const buyOne = makeIntent({ side: "BUY", quantity: 1 });

    it("rejects invalid broker configs fail-closed", () => {
      const invalidConfigs = [
        { feeBps: -1, slippageBps: 0 },
        { feeBps: 10_000, slippageBps: 0 },
        { feeBps: Number.NaN, slippageBps: 0 },
        { feeBps: Number.POSITIVE_INFINITY, slippageBps: 0 },
        { feeBps: 10, slippageBps: -1 },
        { feeBps: 10, slippageBps: 10_000 },
        { feeBps: 10, slippageBps: Number.NaN },
        { feeBps: 10, slippageBps: 20, makerFeeBps: -1 },
        { feeBps: 10, slippageBps: 20, makerFeeBps: 10_000 },
        { feeBps: 10, slippageBps: 20, makerFeeBps: Number.NaN },
      ];

      for (const config of invalidConfigs) {
        expect(executePaperOrder(flat, buyOne, 100, 1, config)).toEqual({
          ok: false,
          error: { code: "INVALID_BROKER_CONFIG" },
        });
      }
    });

    it("rejects invalid market prices fail-closed", () => {
      const config = { feeBps: 10, slippageBps: 0 };
      for (const price of [0, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        expect(executePaperOrder(flat, buyOne, price, 1, config)).toEqual({
          ok: false,
          error: { code: "INVALID_MARKET_PRICE" },
        });
      }
    });

    it("rejects LIMIT orders with null, non-positive, or non-finite limitPrice", () => {
      const config = { feeBps: 10, slippageBps: 0 };
      const baseLimit = makeIntent({
        side: "BUY",
        type: "LIMIT",
        quantity: 1,
        limitPrice: 100,
      });

      for (const badLimit of [null, 0, -50, Number.NaN, Number.POSITIVE_INFINITY]) {
        const crafted = { ...baseLimit, limitPrice: badLimit } as OrderIntent;
        expect(executePaperOrder(flat, crafted, 100, 1, config)).toEqual({
          ok: false,
          error: { code: "INVALID_MARKET_PRICE" },
        });
      }
    });

    it("rejects insufficient cash and insufficient position in spot mode", () => {
      const config = { feeBps: 10, slippageBps: 0 };

      expect(
        executePaperOrder({ cash: 99, positionQuantity: 0, averagePrice: 0 }, buyOne, 100, 1, config),
      ).toEqual({ ok: false, error: { code: "INSUFFICIENT_CASH" } });

      expect(
        executePaperOrder(
          { cash: 1_000, positionQuantity: 0.5, averagePrice: 100 },
          makeIntent({ side: "SELL", quantity: 1 }),
          100,
          1,
          config,
        ),
      ).toEqual({ ok: false, error: { code: "INSUFFICIENT_POSITION" } });
    });

    it("rejects BUY opening long in short mode when cash cannot cover new long exposure", () => {
      const config = { feeBps: 10, slippageBps: 0, allowShort: true };
      expect(
        executePaperOrder(
          { cash: 50, positionQuantity: -1, averagePrice: 100 },
          makeIntent({ side: "BUY", quantity: 3 }),
          100,
          1,
          config,
        ),
      ).toEqual({ ok: false, error: { code: "INSUFFICIENT_CASH" } });
    });
  });

  describe("floating-point dust cleanup", () => {
    it("cleans up floating-point dust to exact 0 for positionQuantity and cash", () => {
      const config = { feeBps: 0, slippageBps: 0 };
      // 0.1 + 0.2 === 0.30000000000000004 in IEEE-754
      const portfolio: PaperPortfolio = {
        cash: 0.3,
        positionQuantity: 0,
        averagePrice: 0,
      };

      const buy1 = executePaperOrder(portfolio, makeIntent({ side: "BUY", quantity: 0.1 }), 1, 1, config);
      expect(buy1.ok).toBe(true);
      if (!buy1.ok) return;

      const buy2 = executePaperOrder(
        buy1.value.portfolio,
        makeIntent({ clientOrderId: "buy-2", side: "BUY", quantity: 0.2 }),
        1,
        2,
        config,
      );
      expect(buy2.ok).toBe(true);
      if (!buy2.ok) return;
      // Cash spent: 0.1 + 0.2 from 0.3 -> dust cleaned to exact 0
      expect(buy2.value.portfolio.cash).toBe(0);

      const sellAll = executePaperOrder(
        buy2.value.portfolio,
        makeIntent({ clientOrderId: "sell-all", side: "SELL", quantity: 0.3 }),
        1,
        3,
        config,
      );
      expect(sellAll.ok).toBe(true);
      if (!sellAll.ok) return;
      // Position 0.30000000000000004 - 0.3 -> dust cleaned to exact 0
      expect(sellAll.value.portfolio.positionQuantity).toBe(0);
      expect(sellAll.value.portfolio.averagePrice).toBe(0);
    });
  });
});
