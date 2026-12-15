import type { PassiveOrder } from "@dodash/models";
import { describe, expect, it } from "vitest";

import { createTradingMachineSession } from "../src/machine-session.js";
import {
  createPortfolioMachineSession,
  initialProductRuntime,
  passiveExposureFloors,
  proposePortfolioRisk,
  sendPortfolioEvent,
  type PortfolioProductRuntime,
} from "../src/portfolio-runtime.js";

const order: PassiveOrder = {
  productId: "BTC-USD",
  clientOrderId: "passive-1",
  side: "BUY",
  quantity: 1,
  limitPrice: 90,
  decisionClose: 300_000,
  intervalMs: 300_000,
  priorStop: null,
};
const reservation = { order, currentQuantity: 2, decisionPrice: 100 };

const slot = (positionQuantity: number): PortfolioProductRuntime => {
  const session = createTradingMachineSession({
    agentId: "paper",
    strategyIds: ["rsi-reversion"],
    maxMarketStalenessMs: 90_000,
  });
  const product = initialProductRuntime(session.record, 10_000);
  session.stop();
  return { ...product, portfolio: { cash: 10_000, positionQuantity, averagePrice: 90 } };
};

const startedPortfolio = () => {
  const session = createPortfolioMachineSession({
    products: ["BTC-USD", "ETH-USD"],
    limits: { maxGrossExposure: 500, maxDailyLoss: 100 },
  });
  session.send({ type: "PORTFOLIO_STARTED" });
  const record = session.record;
  session.stop();
  return record;
};

describe("passiveExposureFloors", () => {
  it("réévalue au mark, sinon au dernier cycle ou au cours de décision, sans libérer une réduction", () => {
    const mark = {
      price: 120, source: "COINBASE_CANDLE_CLOSE", timeframe: "FIVE_MINUTE",
      candleClosedAt: 300_000, maxMarketStalenessMs: 90_000,
    } as const;
    const btc: PortfolioProductRuntime = {
      ...slot(2),
      lastPaperMark: mark,
      lastCycle: {
        cycleId: "cycle", triggeredAt: 300_000, completedAt: 301_000, outcome: "NO_ACTION",
        marketPrice: 130, valuationMark: null, signalCount: 0, clientOrderId: null,
        exchangeOrderId: null, error: null,
      },
    };
    const eth = {
      order: { ...order, productId: "ETH-USD", clientOrderId: "passive-2", limitPrice: 110 },
      currentQuantity: -2,
      decisionPrice: 100,
    };
    expect(passiveExposureFloors([reservation, eth], { "BTC-USD": btc, "ETH-USD": slot(-2) }))
      .toEqual({ "BTC-USD": 360, "ETH-USD": 220 });
    expect(passiveExposureFloors([reservation], { "BTC-USD": { ...btc, lastPaperMark: null } }))
      .toEqual({ "BTC-USD": 390 });
    expect(passiveExposureFloors([reservation], {
      "BTC-USD": { ...btc, lastPaperMark: { ...mark, price: Number.NaN } },
    })).toBeNull();
    expect(passiveExposureFloors([reservation], { "BTC-USD": slot(2) }))
      .toEqual({ "BTC-USD": 300 });
    expect(passiveExposureFloors([{ ...eth, order: { ...eth.order, side: "SELL" } }], { "ETH-USD": slot(-2) }))
      .toEqual({ "ETH-USD": 330 });
  });

  it("distingue l'absence de réservation des preuves invalides ou dupliquées", () => {
    const products = { "BTC-USD": slot(2), "ETH-USD": slot(2) };
    expect(passiveExposureFloors([], products)).toEqual({});
    expect(passiveExposureFloors(null, products)).toBeNull();
    expect(passiveExposureFloors([reservation], {})).toBeNull();
    for (const invalid of [
      { ...reservation, currentQuantity: -2 },
      { ...reservation, decisionPrice: 0 },
      { ...reservation, decisionPrice: Number.MAX_VALUE },
      { ...reservation, order: { ...order, limitPrice: Number.NaN } },
    ]) expect(passiveExposureFloors([invalid], products)).toBeNull();
    for (const duplicate of [
      { ...order, clientOrderId: "other-id" },
      { ...order, productId: "ETH-USD" },
    ]) expect(passiveExposureFloors([reservation, { ...reservation, order: duplicate }], products)).toBeNull();
  });
});

describe("proposePortfolioRisk et journal passif", () => {
  it("relit les planchers à chaque proposition et conserve le chemin historique sans journal", () => {
    const record = startedPortfolio();
    const floors = passiveExposureFloors([reservation], { "BTC-USD": slot(2) });
    const pending = proposePortfolioRisk(record, "BTC-USD", 100, undefined, floors);
    expect(pending.decision).toEqual({ approved: false, reasonCode: "PASSIVE_ORDER_PENDING" });
    const blocked = proposePortfolioRisk(pending.record, "ETH-USD", 201, undefined, floors);
    expect(blocked.decision.reasonCode).toBe("CONSOLIDATED_GROSS_EXPOSURE_LIMIT");
    const invalid = proposePortfolioRisk(blocked.record, "ETH-USD", 201, undefined, null);
    expect(invalid.decision).toEqual({ approved: false, reasonCode: "INVALID_PASSIVE_RESERVATIONS" });
    expect(proposePortfolioRisk(invalid.record, "ETH-USD", 201).decision.approved).toBe(true);
  });

  it("ne réutilise jamais l'approbation du même produit après clôture du portefeuille", () => {
    const approved = proposePortfolioRisk(startedPortfolio(), "BTC-USD", 100);
    expect(approved.decision.approved).toBe(true);
    const first = sendPortfolioEvent(approved.record, { type: "PRODUCT_STOPPED", productId: "BTC-USD" });
    const complete = sendPortfolioEvent(first, { type: "PRODUCT_STOPPED", productId: "ETH-USD" });
    expect(complete.value).toBe("complete");
    expect(proposePortfolioRisk(complete, "BTC-USD", 100).decision.approved).toBe(false);
  });
});
