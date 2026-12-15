import { describe, expect, it } from "vitest";
import { projectSharpe } from "@dodash/models";

import type { PaperTrade } from "../src/paper-broker.js";
import { calculateMetrics } from "../src/metrics.js";

const trade = (price: number, quantity: number, fee: number): PaperTrade => ({
  fill: {
    fillId: `fill-${price}-${quantity}`,
    clientOrderId: "client",
    exchangeOrderId: "exchange",
    price,
    quantity,
    fee,
    executedAt: 1,
  },
  closedQuantity: 0,
  realizedPnl: 0,
});

const closedTrade = (realizedPnl: number): PaperTrade => ({
  ...trade(100, 1, 0),
  closedQuantity: 1,
  realizedPnl,
});

describe("backtest turnover metrics", () => {
  it("rapporte le notionnel échangé brut relativement au capital initial", () => {
    const metrics = calculateMetrics(
      [{ at: 1, equity: 1_000 }],
      [trade(100, 2, 1), trade(50, 3, 0.5)],
      1_000,
    );

    expect(metrics.grossTradedNotional).toBe(350);
    expect(metrics.turnover).toBe(0.35);
    expect(metrics.fees).toBe(1.5);
  });

  it("retourne un turnover nul sans fill", () => {
    const metrics = calculateMetrics([{ at: 1, equity: 1_000 }], [], 1_000);

    expect(metrics.grossTradedNotional).toBe(0);
    expect(metrics.turnover).toBe(0);
  });
});

describe("win rate liquidatif", () => {
  it("est égal au win rate par fills sans position terminale (INV-26)", () => {
    const metrics = calculateMetrics(
      [{ at: 1, equity: 1_000 }],
      [closedTrade(50), closedTrade(-20)],
      1_000,
      0,
    );

    expect(metrics.winRate).toBe(0.5);
    expect(metrics.winRateLiquidative).toBe(metrics.winRate);
  });

  it.each([5, -5])("compte une position terminale %s perdante comme une perte supplémentaire", (quantity) => {
    // realized = +50 ; equity finale 900 ⇒ unrealized = -150.
    const metrics = calculateMetrics(
      [{ at: 1, equity: 1_000 }, { at: 2, equity: 900 }],
      [closedTrade(50)],
      1_000,
      quantity,
    );

    expect(metrics.winRate).toBe(1);
    expect(metrics.winRateLiquidative).toBe(0.5);
  });

  it.each([3, -3])("compte une position terminale %s gagnante comme un gain supplémentaire", (quantity) => {
    // realized = -20 ; equity finale 1_030 ⇒ unrealized = +50.
    const metrics = calculateMetrics(
      [{ at: 1, equity: 1_000 }, { at: 2, equity: 1_030 }],
      [closedTrade(-20)],
      1_000,
      quantity,
    );

    expect(metrics.winRate).toBe(0);
    expect(metrics.winRateLiquidative).toBe(0.5);
  });

  it.each([2, -2])("compte une position terminale %s au pair au dénominateur seulement", (quantity) => {
    // realized = +50 ; equity finale 1_050 ⇒ unrealized = 0.
    const metrics = calculateMetrics(
      [{ at: 1, equity: 1_000 }, { at: 2, equity: 1_050 }],
      [closedTrade(50)],
      1_000,
      quantity,
    );

    expect(metrics.winRateLiquidative).toBe(0.5);
  });

  it("expose un win rate liquidatif nul sans fill ni position", () => {
    const metrics = calculateMetrics([{ at: 1, equity: 1_000 }], [], 1_000);

    expect(metrics.winRateLiquidative).toBe(0);
  });
});

describe("Sharpe des campagnes historiques", () => {
  it("conserve le facteur √252 et la variance d’échantillon du protocole funding-edge", () => {
    // +10 %, −5 %, +10 % donnent une moyenne de 5 % et une variance de 0,0075.
    const curve = [1_000, 1_100, 1_045, 1_149.5].map((equity, index) => ({
      at: index * 86_400_000,
      equity,
    }));
    const { sharpe } = calculateMetrics(curve, [], 1_000);
    const projected = projectSharpe(curve, { kind: "LEGACY_252" });
    expect(sharpe).toBeCloseTo((0.05 / Math.sqrt(0.0075)) * Math.sqrt(252), 12);
    expect(projected).toMatchObject({ ok: true, periodsPerYear: 252, observations: 3 });
    if (projected.ok) {
      expect(projected.sharpe).toBeCloseTo(sharpe, 12);
    }
  });
});
