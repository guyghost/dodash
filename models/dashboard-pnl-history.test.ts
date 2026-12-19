import { describe, expect, it } from "vitest";

import {
  DASHBOARD_PNL_HISTORY_MAX_CYCLES,
  projectDashboardPnlHistory,
  type DashboardPnlCycleRow,
  type DashboardPnlOrderRow,
} from "./dashboard-pnl-history.js";

const t0 = 1_700_000_000_000;

const cycleRow = (
  cycleId: string,
  triggeredAt: number,
  artifacts: Record<string, unknown>,
): DashboardPnlCycleRow => ({
  cycleId,
  triggeredAt,
  completedAt: triggeredAt + 4_000,
  outcome: "ORDER_CONFIRMED",
  artifactsJson: JSON.stringify(artifacts),
});

const orderRow = (
  clientOrderId: string,
  cycleId: string,
  submission: Record<string, unknown>,
): DashboardPnlOrderRow => ({
  clientOrderId,
  cycleId,
  status: String(submission.status),
  executionJson: JSON.stringify(submission),
});

const market = (close: number) => ({
  market: {
    productId: "BTC-USD",
    timeframe: "FIVE_MINUTE",
    candles: [{ close }],
    valuationMark: {
      price: close,
      source: "COINBASE_CANDLE_CLOSE",
      timeframe: "FIVE_MINUTE",
      candleClosedAt: t0 + 1_000,
      maxMarketStalenessMs: 1_000_000,
    },
  },
});

const buyPlan = (stop: number, take: number) => ({
  risk: {
    status: "APPROVED",
    stopLossPrice: stop,
    takeProfitPrice: take,
    projectedPositionNotional: 1_000,
    projectedGrossExposure: 1_000,
  },
});

const buyIntent = (quantity: number) => ({
  clientOrderId: `order-${quantity}`,
  decisionId: "decision-1",
  strategyIds: ["breakout"],
  productId: "BTC-USD",
  side: "BUY",
  type: "MARKET",
  quantity,
  limitPrice: null,
});

const confirmedSubmission = (
  portfolio: { cash: number; positionQuantity: number; averagePrice: number },
  fill: { price: number; quantity: number; fee: number },
  protectiveOrderId?: string,
) => ({
  status: "CONFIRMED",
  exchangeOrderId: "exchange-1",
  portfolio,
  fill,
  ...(protectiveOrderId === undefined ? {} : { protectiveOrderId }),
});

describe("PR5 — lectures des limites différées", () => {
  const executedAt = t0 + 301_000;
  const passiveExecution = "NEXT_PRIMARY_CLOSE";
  const order = { ...buyIntent(1), type: "LIMIT", limitPrice: 100 };
  const fill = { price: 100, quantity: 1, fee: 1, executedAt };
  const submission = confirmedSubmission({ cash: 899, positionQuantity: 1, averagePrice: 100 }, fill);
  const parent = {
    ...cycleRow("parent", t0 + 2_000, {
      ...market(101), order, passiveExecution, execution: submission, ...buyPlan(90, 110),
    }),
    completedAt: executedAt + 60_000,
  };
  const confirmed = orderRow("buy", "parent", submission);

  it("applique le fill à T+D, après un réveil intermédiaire et avant la décision simultanée", () => {
    const before = { ...cycleRow("before", t0 + 100_000, market(105)), outcome: "NO_ACTION" };
    const after = { ...cycleRow("after", executedAt, market(102)), outcome: "NO_ACTION" };
    const result = projectDashboardPnlHistory([after, parent, before], [confirmed], 3);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.cycles).toMatchObject([
      { cycleId: "after", valuation: { equity: 1001 } },
      { cycleId: "parent", passiveExecution, triggeredAt: parent.triggeredAt, completedAt: parent.completedAt,
        executedAt, valuation: { asOf: executedAt }, fee: 1, side: "BUY" },
      { cycleId: "before", valuation: null },
    ]);
    expect(result.value.equityCurve.map(point => point.t)).toEqual([executedAt, after.completedAt]);
    expect(result.value.protection?.stopLossPrice).toBe(90);
  });

  it.each(["ORDER_PENDING", "ORDER_EXPIRED", "CANCELLED"])("%s ne crée ni débit, ni fill, ni protection", outcome => {
    const row = { ...parent, outcome, completedAt: outcome === "ORDER_PENDING" ? null : parent.completedAt,
      artifactsJson: JSON.stringify({ ...market(101), order, passiveExecution, ...buyPlan(90, 110) }) };
    const result = projectDashboardPnlHistory([row], [{ ...confirmed, status: outcome.replace("ORDER_", ""), executionJson: null }], 1);
    expect(result).toMatchObject({ ok: true, value: { openPosition: null, protection: null, equityCurve: [],
      cycles: [{ passiveExecution, outcome, completedAt: row.completedAt, side: null, fee: null, realizedPnl: null }] } });
    expect(projectDashboardPnlHistory([row], [confirmed], 1)).toMatchObject({ ok: false, error: { code: "INVALID_EXECUTION_JSON" } });
  });

  it("refuse un règlement sans preuve horaire concordante dans le journal", () => {
    const wrong = orderRow("buy", "parent", { ...submission, fill: { ...fill, executedAt: parent.triggeredAt } });
    expect(projectDashboardPnlHistory([parent], [wrong], 1)).toMatchObject({ ok: false, error: { code: "INVALID_EXECUTION_JSON" } });
    const missing = { ...parent, artifactsJson: JSON.stringify({ order, passiveExecution }) };
    expect(projectDashboardPnlHistory([missing], [confirmed], 1)).toMatchObject({ ok: false, error: { code: "INVALID_ARTIFACTS_JSON" } });
  });

  it("conserve l’horloge historique pour MARKET même dans une campagne différée", () => {
    const row = { ...parent, artifactsJson: JSON.stringify({ ...market(101), order: buyIntent(1), passiveExecution }) };
    const result = projectDashboardPnlHistory([row], [confirmed], 1);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.cycles[0]).not.toHaveProperty("executedAt");
    expect(result.value.equityCurve[0]?.t).toBe(row.completedAt);
  });
});

describe("projectDashboardPnlHistory", () => {
  it("projects an empty window as an empty read-only projection", () => {
    const result = projectDashboardPnlHistory([], [], 30);
    expect(result).toEqual({
      ok: true,
      value: {
        equityCurve: [],
        cycles: [],
        openPosition: null,
        protection: null,
      },
    });
  });

  it("aggregates equity, fees, realized pnl and slippage over a buy then sell", () => {
    const cycles = [
      cycleRow("cycle-buy", t0, {
        ...market(60_000),
        order: {
          clientOrderId: "order-1",
          decisionId: "decision-1",
          strategyIds: ["breakout"],
          productId: "BTC-USD",
          side: "BUY",
          type: "MARKET",
          quantity: 0.1,
          limitPrice: null,
        },
        ...buyPlan(58_000, 63_000),
      }),
      cycleRow("cycle-hold", t0 + 300_000, market(61_000)),
      cycleRow("cycle-sell", t0 + 600_000, {
        ...market(62_000),
        order: {
          clientOrderId: "order-2",
          decisionId: "decision-2",
          strategyIds: ["breakout"],
          productId: "BTC-USD",
          side: "SELL",
          type: "MARKET",
          quantity: 0.1,
          limitPrice: null,
        },
      }),
    ];
    const orders = [
      orderRow(
        "order-1",
        "cycle-buy",
        confirmedSubmission(
          { cash: 401.5, positionQuantity: 0.1, averagePrice: 60_098.5 },
          { price: 60_060, quantity: 0.1, fee: 1.5 },
          "protective-1",
        ),
      ),
      orderRow(
        "order-2",
        "cycle-sell",
        confirmedSubmission(
          { cash: 1_619.5, positionQuantity: 0, averagePrice: 0 },
          { price: 62_010, quantity: 0.1, fee: 2 },
        ),
      ),
    ];

    const result = projectDashboardPnlHistory(cycles, orders, 30);
    if (!result.ok) throw new Error("projection must succeed");

    // Équité : post-trade marquée au close du cycle, ordre chronologique.
    expect(result.value.equityCurve.map(({ t, equity, valuation }) => ({ t, equity, quality: valuation.quality }))).toEqual([
      { t: t0 + 4_000, equity: 401.5 + 0.1 * 60_000, quality: "fresh" },
      { t: t0 + 304_000, equity: 401.5 + 0.1 * 61_000, quality: "fresh" },
      { t: t0 + 604_000, equity: 1_619.5, quality: "fresh" },
    ]);

    // Cycles : plus récent d'abord.
    expect(result.value.cycles.map((cycle) => cycle.cycleId)).toEqual([
      "cycle-sell",
      "cycle-hold",
      "cycle-buy",
    ]);

    const buy = result.value.cycles[2];
    if (buy === undefined) throw new Error("buy cycle missing");
    expect(buy.side).toBe("BUY");
    expect(buy.quantity).toBe(0.1);
    expect(buy.fillPrice).toBe(60_060);
    expect(buy.fee).toBe(1.5);
    expect(buy.realizedPnl).toBeNull();
    // Slippage BUY au-dessus du mark = défavorable = positif.
    expect(buy.slippageBps).toBeCloseTo(((60_060 - 60_000) / 60_000) * 10_000, 9);

    const hold = result.value.cycles[1];
    if (hold === undefined) throw new Error("hold cycle missing");
    expect(hold.side).toBeNull();
    expect(hold.fee).toBeNull();
    expect(hold.marketPrice).toBe(61_000);

    const sell = result.value.cycles[0];
    if (sell === undefined) throw new Error("sell cycle missing");
    // Réalisé : (62_010 − 60_098,5) × 0,1 − 2.
    expect(sell.realizedPnl).toBeCloseTo((62_010 - 60_098.5) * 0.1 - 2, 9);
    // Slippage SELL sous le mark = défavorable = positif.
    expect(sell.slippageBps).toBeCloseTo(((62_000 - 62_010) / 62_000) * 10_000, 9);

    // Position close : plus de protection exposée.
    expect(result.value.openPosition).toBeNull();
    expect(result.value.protection).toBeNull();
  });

  it("exposes the latest confirmed buy protection while the position stays open", () => {
    const cycles = [
      cycleRow("cycle-1", t0, {
        ...market(60_000),
        order: buyIntent(0.1),
        ...buyPlan(58_000, 63_000),
      }),
      cycleRow("cycle-2", t0 + 300_000, {
        ...market(61_000),
        order: buyIntent(0.2),
        ...buyPlan(58_800, 64_000),
      }),
    ];
    const orders = [
      orderRow(
        "order-1",
        "cycle-1",
        confirmedSubmission(
          { cash: 401.5, positionQuantity: 0.1, averagePrice: 60_098.5 },
          { price: 60_060, quantity: 0.1, fee: 1.5 },
          "protective-1",
        ),
      ),
      orderRow(
        "order-2",
        "cycle-2",
        confirmedSubmission(
          { cash: 198.5, positionQuantity: 0.2, averagePrice: 60_098.5 },
          { price: 61_050, quantity: 0.1, fee: 1.6 },
          "protective-2",
        ),
      ),
    ];

    const result = projectDashboardPnlHistory(cycles, orders, 30);
    if (!result.ok) throw new Error("projection must succeed");
    expect(result.value.openPosition).toEqual({
      quantity: 0.2,
      averagePrice: 60_098.5,
    });
    expect(result.value.protection).toEqual({
      stopLossPrice: 58_800,
      takeProfitPrice: 64_000,
      protectiveOrderConfirmed: true,
    });
  });

  it("fails closed on an open position without any known protection", () => {
    const cycles = [cycleRow("cycle-1", t0, market(60_000))];
    const orders = [
      orderRow(
        "order-1",
        "cycle-1",
        confirmedSubmission(
          { cash: 401.5, positionQuantity: 0.1, averagePrice: 60_098.5 },
          { price: 60_060, quantity: 0.1, fee: 1.5 },
        ),
      ),
    ];
    const result = projectDashboardPnlHistory(cycles, orders, 30);
    if (!result.ok) throw new Error("projection must succeed");
    expect(result.value.openPosition).not.toBeNull();
    expect(result.value.protection).toBeNull();
  });

  it("consumes non-carrying statuses without inventing facts", () => {
    const cycles = [cycleRow("cycle-1", t0, market(60_000))];
    const orders = [
      orderRow("order-1", "cycle-1", { status: "REJECTED" }),
      orderRow("order-2", "cycle-1", {
        status: "TERMINAL_FAILED",
        exchangeOrderId: null,
        fill: null,
      }),
    ];
    const result = projectDashboardPnlHistory(cycles, orders, 30);
    if (!result.ok) throw new Error("projection must succeed");
    expect(result.value.equityCurve).toEqual([]);
    const hold = result.value.cycles[0];
    if (hold === undefined) throw new Error("cycle missing");
    expect(hold.side).toBeNull();
    expect(result.value.openPosition).toBeNull();
  });

  it("does not consume any provisional facts from an UNKNOWN outcome", () => {
    const unresolved = {
      status: "UNKNOWN",
      portfolio: { cash: 9_999, positionQuantity: 0, averagePrice: 0 },
      fill: { price: 250, quantity: 1, fee: 0.1 },
    };
    const result = projectDashboardPnlHistory(
      [cycleRow("c", t0, { ...market(250), order: buyIntent(1) })],
      [{ ...orderRow("o", "c", unresolved), status: "OUTCOME_UNKNOWN" }],
      1,
    );
    expect(result).toMatchObject({
      ok: true,
      value: { equityCurve: [], cycles: [{ side: null, fee: null, valuation: null }] },
    });
  });

  it.each([
    { source: "market", productId: "ETH-USD", order: buyIntent(1) },
    { source: "order", productId: "BTC-USD", order: { ...buyIntent(1), productId: "ETH-USD" } },
  ])("rejects contradictory product identities in $source instead of merging pairs", ({ productId, order }) => {
    const cycle = { ...cycleRow("c", t0, { ...market(250), order }), productId };
    expect(projectDashboardPnlHistory([cycle], [], 1)).toEqual({
      ok: false, error: { code: "INVALID_ARTIFACTS_JSON" },
    });
  });

  it("never carries the last product into an unassigned multi-product cycle", () => {
    const cycles = [
      cycleRow("btc", t0, market(250)),
      cycleRow("unknown", t0 + 300_000, {}),
      { ...cycleRow("eth", t0 + 600_000, {}), productId: "ETH-USD" },
    ];
    const orders = [
      orderRow("o", "btc", confirmedSubmission(
        { cash: 750, positionQuantity: 1, averagePrice: 250 },
        { price: 250, quantity: 1, fee: 0 },
      )),
    ];
    const result = projectDashboardPnlHistory(cycles, orders, 3);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.cycles[1]?.valuation).toBeNull();
    expect(result.value.equityCurve).toHaveLength(1);
    expect(result.value.equityCurve[0]?.productId).toBe("BTC-USD");
  });

  it("orders the equity curve by observation time when products finish out of order", () => {
    const cycles = [
      { ...cycleRow("late", t0, {}), productId: "BTC-USD", completedAt: t0 + 9_000 },
      { ...cycleRow("early", t0 + 1_000, {}), productId: "ETH-USD" },
    ];
    const orders = cycles.map(({ cycleId }) => orderRow(cycleId, cycleId, {
      status: "CONFIRMED", fill: null, portfolio: { cash: 100, positionQuantity: 0, averagePrice: 0 },
    }));
    const result = projectDashboardPnlHistory(cycles, orders, 2);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.equityCurve.map((p) => p.t)).toEqual([t0 + 5_000, t0 + 9_000]);
    expect(result.value.cycles.map((c) => c.cycleId)).toEqual(["early", "late"]);
  });

  it("does not attribute an unassigned execution in a multi-product window", () => {
    const cycles = [
      { ...cycleRow("btc", t0, {}), productId: "BTC-USD" },
      { ...cycleRow("eth", t0 + 1_000, {}), productId: "ETH-USD" },
      cycleRow("unknown", t0 + 2_000, { order: { side: "BUY", quantity: 1 } }),
    ];
    const order = orderRow("o", "unknown", confirmedSubmission(
      { cash: 750, positionQuantity: 1, averagePrice: 250 },
      { price: 250, quantity: 1, fee: 0 },
    ));
    expect(projectDashboardPnlHistory(cycles, [order], 3)).toEqual({
      ok: false, error: { code: "INVALID_ORDER_ROW" },
    });
    const identified = projectDashboardPnlHistory(cycles, [{ ...order, productId: "BTC-USD" }], 3);
    if (!identified.ok) throw new Error(identified.error.code);
    expect(identified.value.cycles[0]?.productId).toBe("BTC-USD");
  });

  it("rejects a confirmed payload on a rejected order", () => {
    const order = orderRow("o", "c", confirmedSubmission(
      { cash: 750, positionQuantity: 1, averagePrice: 250 },
      { price: 250, quantity: 1, fee: 0 },
    ));
    expect(projectDashboardPnlHistory(
      [cycleRow("c", t0, { ...market(250), order: buyIntent(1) })],
      [{ ...order, status: "REJECTED" }],
      1,
    )).toEqual({ ok: false, error: { code: "INVALID_EXECUTION_JSON" } });
  });

  it("treats a protection failure fill as a realized sell", () => {
    const cycles = [
      cycleRow("cycle-1", t0, {
        ...market(60_000),
        ...buyPlan(58_000, 63_000),
      }),
      cycleRow("cycle-2", t0 + 300_000, market(55_000)),
    ];
    const orders = [
      orderRow(
        "order-1",
        "cycle-1",
        confirmedSubmission(
          { cash: 401.5, positionQuantity: 0.1, averagePrice: 60_098.5 },
          { price: 60_060, quantity: 0.1, fee: 1.5 },
          "protective-1",
        ),
      ),
      orderRow("order-2", "cycle-2", {
        status: "PROTECTION_FAILED",
        exchangeOrderId: "exchange-9",
        portfolio: { cash: 949.5, positionQuantity: 0, averagePrice: 0 },
        fill: { price: 55_001, quantity: 0.1, fee: 1.1 },
        protectiveOrderId: "protective-1",
      }),
    ];
    const result = projectDashboardPnlHistory(cycles, orders, 30);
    if (!result.ok) throw new Error("projection must succeed");
    const sell = result.value.cycles[0]; // plus récent d'abord
    if (sell === undefined) throw new Error("sell cycle missing");
    expect(sell.side).toBe("SELL"); // sortie de vente inférée du fill forcé
    expect(sell.realizedPnl).toBeCloseTo((55_001 - 60_098.5) * 0.1 - 1.1, 9);
    expect(result.value.openPosition).toBeNull();
  });

  it("keeps a confirmed fill without fill facts portfolio-only", () => {
    const cycles = [cycleRow("cycle-1", t0, market(60_000))];
    const orders = [
      orderRow("order-1", "cycle-1", {
        status: "CONFIRMED",
        exchangeOrderId: "perp-1",
        portfolio: { cash: 1_000, positionQuantity: 0, averagePrice: 0 },
        fill: null,
      }),
    ];
    const result = projectDashboardPnlHistory(cycles, orders, 30);
    if (!result.ok) throw new Error("projection must succeed");
    const perp = result.value.cycles[0];
    if (perp === undefined) throw new Error("cycle missing");
    expect(perp.side).toBeNull();
    expect(result.value.equityCurve).toEqual([
      expect.objectContaining({ t: t0 + 4_000, equity: 1_000, valuation: expect.objectContaining({ quality: "fresh" }) }),
    ]);
  });

  it("keeps a stale dated mark explicit and never refreshes it on a marketless cycle", () => {
    const staleMark = {
      price: 60_000,
      source: "COINBASE_CANDLE_CLOSE",
      timeframe: "FIVE_MINUTE",
      candleClosedAt: t0 + 1_000,
      maxMarketStalenessMs: 1_000,
    };
    const cycles = [
      cycleRow("cycle-buy", t0, {
        market: { ...market(60_000).market, valuationMark: staleMark },
      }),
      cycleRow("cycle-market-failed", t0 + 300_000, {}),
    ];
    const orders = [
      orderRow(
        "order-1",
        "cycle-buy",
        confirmedSubmission(
          { cash: 401.5, positionQuantity: 0.1, averagePrice: 60_098.5 },
          { price: 60_060, quantity: 0.1, fee: 1.5 },
        ),
      ),
    ];
    const result = projectDashboardPnlHistory(cycles, orders, 30);
    if (!result.ok) throw new Error("projection must succeed");
    expect(result.value.equityCurve.map((point) => point.valuation)).toMatchObject([
      { quality: "stale", candleClosedAt: t0 + 1_000, ageMs: 3_000 },
      { quality: "stale", candleClosedAt: t0 + 1_000, ageMs: 303_000 },
    ]);
    expect(result.value.equityCurve[1]?.equity).toBe(401.5 + 0.1 * 60_000);
  });

  it("does not infer a dated mark from a legacy candle for an open position", () => {
    const legacy = {
      market: { productId: "BTC-USD", timeframe: "FIVE_MINUTE", candles: [{ close: 60_000 }] },
    };
    const result = projectDashboardPnlHistory(
      [cycleRow("legacy-cycle", t0, legacy)],
      [
        orderRow(
          "order-legacy",
          "legacy-cycle",
          confirmedSubmission(
            { cash: 401.5, positionQuantity: 0.1, averagePrice: 60_098.5 },
            { price: 60_060, quantity: 0.1, fee: 1.5 },
          ),
        ),
      ],
      30,
    );
    if (!result.ok) throw new Error("legacy history must remain readable");
    expect(result.value.equityCurve[0]).toMatchObject({
      equity: null,
      valuation: { quality: "unavailable", markPrice: null, candleClosedAt: null },
    });
    expect(result.value.cycles[0]?.marketPrice).toBe(60_000);
  });

  it("bounds the window and rejects cycles beyond the limit", () => {
    const cycle = cycleRow("cycle-1", t0, market(60_000));
    expect(
      projectDashboardPnlHistory([], [], DASHBOARD_PNL_HISTORY_MAX_CYCLES).ok,
    ).toBe(true);
    expect(
      projectDashboardPnlHistory([], [], DASHBOARD_PNL_HISTORY_MAX_CYCLES + 1),
    ).toEqual({ ok: false, error: { code: "INVALID_LIMIT" } });
    expect(projectDashboardPnlHistory([], [], 0)).toEqual({
      ok: false,
      error: { code: "INVALID_LIMIT" },
    });
    expect(projectDashboardPnlHistory([], [], 1.5)).toEqual({
      ok: false,
      error: { code: "INVALID_LIMIT" },
    });
    expect(projectDashboardPnlHistory([cycle, cycle], [], 1)).toEqual({
      ok: false,
      error: { code: "INVALID_LIMIT" },
    });
  });

  it("fails closed on malformed raw records instead of projecting partial data", () => {
    const base = { cash: 1, positionQuantity: 0, averagePrice: 0 };
    const cases: readonly [
      readonly DashboardPnlCycleRow[],
      readonly DashboardPnlOrderRow[],
      // biome-ignore lint/suspicious/noExplicitAny: typage des erreurs attendues
      any,
    ][] = [
      [
        [{ ...cycleRow("c", t0, market(60_000)), cycleId: "" }],
        [],
        "INVALID_CYCLE_ROW",
      ],
      [
        [{ ...cycleRow("c", t0, market(60_000)), triggeredAt: -1 }],
        [],
        "INVALID_CYCLE_ROW",
      ],
      [
        [cycleRow("c", t0, market(60_000)), { ...cycleRow("c2", t0 + 1, market(1)), outcome: "" }],
        [],
        "INVALID_CYCLE_ROW",
      ],
      [[cycleRow("c", t0, {})], [], null],
      [
        [{ ...cycleRow("c", t0, market(60_000)), artifactsJson: "{not json" }],
        [],
        "INVALID_ARTIFACTS_JSON",
      ],
      [
        [cycleRow("c", t0, { market: { candles: [{ close: -1 }] } })],
        [],
        "INVALID_ARTIFACTS_JSON",
      ],
      [
        [cycleRow("c", t0, { risk: { status: "APPROVED", stopLossPrice: 1 } })],
        [],
        "INVALID_ARTIFACTS_JSON",
      ],
      [
        [cycleRow("c", t0, market(60_000))],
        [{ ...orderRow("o", "c", { status: "CONFIRMED" }), clientOrderId: "" }],
        "INVALID_ORDER_ROW",
      ],
      [
        [cycleRow("c", t0, market(60_000))],
        [orderRow("o", "c", { status: "MYSTERY" })],
        "INVALID_EXECUTION_JSON",
      ],
      [
        [cycleRow("c", t0, market(60_000))],
        [orderRow("o", "c", { status: "CONFIRMED", portfolio: { cash: "1" } })],
        "INVALID_EXECUTION_JSON",
      ],
      [
        [cycleRow("c", t0, market(60_000))],
        [
          orderRow("o", "c", {
            status: "CONFIRMED",
            portfolio: base,
            fill: { price: 0, quantity: 1, fee: 1 },
          }),
        ],
        "INVALID_EXECUTION_JSON",
      ],
    ];
    for (const [cycles, orders, code] of cases) {
      const result = projectDashboardPnlHistory(cycles, orders, 30);
      if (code === null) {
        expect(result.ok).toBe(true);
      } else {
        expect(result).toEqual({ ok: false, error: { code } });
      }
    }
  });

  it("isolates carried portfolio, valuation mark and realized PnL per productId in multi-product mode", () => {
    const ethBuyCycle: DashboardPnlCycleRow = {
      cycleId: "eth-buy",
      productId: "ETH-USD",
      triggeredAt: t0,
      completedAt: t0 + 1_000,
      outcome: "ORDER_CONFIRMED",
      artifactsJson: JSON.stringify({
        market: {
          productId: "ETH-USD",
          timeframe: "ONE_MINUTE",
          candles: [{ close: 1800 }],
          valuationMark: {
            price: 1800,
            source: "HYPERLIQUID_CANDLE_CLOSE",
            timeframe: "ONE_MINUTE",
            candleClosedAt: t0,
            maxMarketStalenessMs: 120_000,
          },
        },
        order: {
          clientOrderId: "order-eth-buy",
          decisionId: "dec-eth-buy",
          strategyIds: ["rsi-reversion"],
          productId: "ETH-USD",
          side: "BUY",
          type: "LIMIT",
          quantity: 1,
          limitPrice: 1800,
        },
      }),
    };
    const xrpBuyCycle: DashboardPnlCycleRow = {
      cycleId: "xrp-buy",
      productId: "XRP-USD",
      triggeredAt: t0 + 2_000,
      completedAt: t0 + 3_000,
      outcome: "ORDER_CONFIRMED",
      artifactsJson: JSON.stringify({
        market: {
          productId: "XRP-USD",
          timeframe: "ONE_MINUTE",
          candles: [{ close: 0.99 }],
          valuationMark: {
            price: 0.99,
            source: "HYPERLIQUID_CANDLE_CLOSE",
            timeframe: "ONE_MINUTE",
            candleClosedAt: t0,
            maxMarketStalenessMs: 120_000,
          },
        },
        order: {
          clientOrderId: "order-xrp-buy",
          decisionId: "dec-xrp-buy",
          strategyIds: ["rsi-reversion"],
          productId: "XRP-USD",
          side: "BUY",
          type: "LIMIT",
          quantity: 1000,
          limitPrice: 0.99,
        },
      }),
    };
    const xrpSellCycle: DashboardPnlCycleRow = {
      cycleId: "xrp-sell",
      productId: "XRP-USD",
      triggeredAt: t0 + 62_000,
      completedAt: t0 + 63_000,
      outcome: "ORDER_CONFIRMED",
      artifactsJson: JSON.stringify({
        market: {
          productId: "XRP-USD",
          timeframe: "ONE_MINUTE",
          candles: [{ close: 1.0 }],
          valuationMark: {
            price: 1.0,
            source: "HYPERLIQUID_CANDLE_CLOSE",
            timeframe: "ONE_MINUTE",
            candleClosedAt: t0 + 60_000,
            maxMarketStalenessMs: 120_000,
          },
        },
        order: {
          clientOrderId: "order-xrp-sell",
          decisionId: "dec-xrp-sell",
          strategyIds: ["rsi-reversion"],
          productId: "XRP-USD",
          side: "SELL",
          type: "LIMIT",
          quantity: 1000,
          limitPrice: 1.0,
        },
      }),
    };

    const orders: DashboardPnlOrderRow[] = [
      orderRow(
        "order-eth-buy",
        "eth-buy",
        confirmedSubmission(
          { cash: 8200, positionQuantity: 1, averagePrice: 1800 },
          { price: 1800, quantity: 1, fee: 0.18 },
        ),
      ),
      orderRow(
        "order-xrp-buy",
        "xrp-buy",
        confirmedSubmission(
          { cash: 9010, positionQuantity: 1000, averagePrice: 0.99 },
          { price: 0.99, quantity: 1000, fee: 0.1 },
        ),
      ),
      orderRow(
        "order-xrp-sell",
        "xrp-sell",
        confirmedSubmission(
          { cash: 10009.9, positionQuantity: 0, averagePrice: 0 },
          { price: 1.0, quantity: 1000, fee: 0.1 },
        ),
      ),
    ];

    const result = projectDashboardPnlHistory(
      [ethBuyCycle, xrpBuyCycle, xrpSellCycle],
      orders,
      30,
    );
    if (!result.ok) throw new Error("multi-product projection must succeed");
    const sell = result.value.cycles[0];
    expect(sell?.productId).toBe("XRP-USD");
    expect(sell?.realizedPnl).toBeCloseTo((1.0 - 0.99) * 1000 - 0.1, 8);
    expect(result.value.openPositionsByProduct).toEqual({
      "ETH-USD": { quantity: 1, averagePrice: 1800 },
    });
  });

  it("honors persisted realizedPnl when the opening order aged out of the SQL window (v9)", () => {
    const closeOnlyCycle: DashboardPnlCycleRow = {
      cycleId: "btc-close-aged",
      productId: "BTC-USD",
      triggeredAt: t0 + 900_000,
      completedAt: t0 + 901_000,
      outcome: "ORDER_CONFIRMED",
      artifactsJson: JSON.stringify({
        market: {
          productId: "BTC-USD",
          timeframe: "FIVE_MINUTE",
          candles: [{ close: 68_500 }],
          valuationMark: {
            price: 68_500,
            source: "HYPERLIQUID_CANDLE_CLOSE",
            timeframe: "FIVE_MINUTE",
            candleClosedAt: t0 + 900_000,
            maxMarketStalenessMs: 420_000,
          },
        },
        order: {
          clientOrderId: "order-btc-close",
          decisionId: "dec-btc-close",
          strategyIds: ["rsi-reversion"],
          productId: "BTC-USD",
          side: "SELL",
          type: "LIMIT",
          quantity: 0.05,
          limitPrice: 68_500,
        },
      }),
    };
    const closeOrder: DashboardPnlOrderRow = orderRow(
      "order-btc-close",
      "btc-close-aged",
      {
        status: "CONFIRMED",
        exchangeOrderId: "paper:order-btc-close",
        portfolio: { cash: 10_014.25, positionQuantity: 0, averagePrice: 0 },
        fill: { price: 68_500, quantity: 0.05, fee: 0.34 },
        realizedPnl: 14.25,
      },
    );

    const result = projectDashboardPnlHistory([closeOnlyCycle], [closeOrder], 30);
    if (!result.ok) throw new Error("projection must succeed");
    expect(result.value.cycles[0]?.realizedPnl).toBe(14.25);
  });
});
