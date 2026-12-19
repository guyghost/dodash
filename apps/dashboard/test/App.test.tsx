import { LIVE_TRADING_POLICY, projectDashboardPnlHistory } from "@dodash/models";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App, type AppGateways } from "../src/App.js";
import { consolidatedEquity, equityGeometry } from "../src/equity-chart.js";
import {
  DashboardRequestError,
  parsePnlHistory,
  type AgentStateView,
  type CycleView,
  type DashboardGateway,
  type PnlHistoryView,
  type PortfolioSummaryView,
  type StartConfiguration,
} from "../src/dashboard-api.js";

const stoppedAgent = (): AgentStateView => ({
  enabled: false,
  phase: "stopped",
  updatedAt: Date.UTC(2026, 7, 26, 12),
  configuration: null,
  portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
  dailyPnl: 0,
  nextWakeAt: null,
  lastTradeAt: null,
  lastCycle: null,
  portfolioSummary: singleProductSummary(),
  paperValuation: null,
  indicators: null,
});

const testValuation = (
  asOf: number,
  equity: number | null,
  markPrice: number | null,
  exposureNotional = markPrice === null ? 0 : markPrice,
) => ({
  asOf,
  equity,
  exposureNotional,
  exposureQuality: "fresh" as const,
  markPrice,
  markSource: markPrice === null ? null : "COINBASE_CANDLE_CLOSE" as const,
  timeframe: markPrice === null ? null : "FIVE_MINUTE",
  candleClosedAt: markPrice === null ? null : asOf - 1_000,
  ageMs: markPrice === null ? null : 1_000,
  quality: markPrice === null ? "unavailable" as const : "fresh" as const,
});

const emptyPnlHistory = (): PnlHistoryView => ({
  equityCurve: [],
  cycles: [],
  openPosition: null,
  protection: null,
});

const singleProductSummary = (): PortfolioSummaryView =>
  Object.freeze({ kind: "single-product" });

const portfolioSummary = (): PortfolioSummaryView =>
  Object.freeze({
    kind: "portfolio",
    phase: "running",
    killSwitchActive: false,
    asOf: Date.UTC(2026, 7, 26, 12),
    products: [
      Object.freeze({
        productId: "BTC-USD",
        phase: "waiting",
        status: "running" as const,
        cash: 5_000,
        positionQuantity: 0.1,
        averagePrice: 60_000,
        marketPrice: 62_000,
        valuation: testValuation(Date.UTC(2026, 7, 26, 12), 11_200, 62_000, 6_200),
        grossExposure: 6_200,
        exposureQuality: "fresh" as const,
        maxGrossExposure: 20_000,
        dailyPnl: 42.5,
        lastCycle: Object.freeze({
          cycleId: "cycle-1",
          triggeredAt: Date.UTC(2026, 7, 26, 11),
          completedAt: Date.UTC(2026, 7, 26, 11, 1),
          outcome: "ORDER_CONFIRMED",
          marketPrice: 62_000,
        }),
      }),
      Object.freeze({
        productId: "ETH-USD",
        phase: "halted",
        status: "halted" as const,
        cash: 1_000,
        positionQuantity: 0,
        averagePrice: 0,
        marketPrice: null,
        valuation: testValuation(Date.UTC(2026, 7, 26, 12), 1_000, null),
        grossExposure: 0,
        exposureQuality: "fresh" as const,
        maxGrossExposure: 12_000,
        dailyPnl: -10,
        lastCycle: null,
      }),
    ],
    consolidated: Object.freeze({
      equity: 12_200,
      valuationQuality: "unavailable" as const,
      grossExposure: 6_200,
      exposureQuality: "fresh" as const,
      maxGrossExposure: 30_000,
      dailyPnl: 32.5,
      maxDailyLoss: 1_500,
    }),
  });

const createGateway = (
  overrides: Partial<DashboardGateway> = {},
): DashboardGateway => ({
  loadState: async () => stoppedAgent(),
  loadCycles: async (): Promise<readonly CycleView[]> => [],
  loadPnlHistory: async () => emptyPnlHistory(),
  command: async () => stoppedAgent(),
  submitPerpOrder: async () => { throw new Error("unexpected perp order"); },
  ...overrides,
});

const gateways = (gateway: DashboardGateway): AppGateways => ({
  createHttp: () => gateway,
  createDemo: () => gateway,
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (globalThis as { ethereum?: unknown }).ethereum;
});

describe("dashboard journey", () => {
  it.each([ ["ORDER_PENDING", "Ordre en attente"], ["ORDER_EXPIRED", "Ordre expiré"] ])(
    "PR5 — affiche %s sans annoncer un trade ni une absence de signal", async (outcome, label) => {
      const gateway = createGateway({ loadState: async () => ({
        ...stoppedAgent(), enabled: true, phase: "waiting",
        configuration: { productId: "BTC-USD", timeframe: "FIVE_MINUTE", executionMode: "paper",
          strategyIds: ["breakout"], intervalSeconds: 300, passiveExecution: "NEXT_PRIMARY_CLOSE" },
        lastCycle: { cycleId: "previous", outcome: "ORDER_CONFIRMED", completedAt: 100, marketPrice: 100, signalCount: 1 },
      }), loadCycles: async () => [{ cycleId: "parent", triggeredAt: 200, passiveExecution: "NEXT_PRIMARY_CLOSE",
        completedAt: outcome === "ORDER_PENDING" ? null : 500, phase: "waiting", outcome }] });
      render(<App gateways={gateways(gateway)} />);
      await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
      await screen.findByRole("heading", { name: "Piloter la boucle" });
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
      expect(screen.queryByText("Trade exécuté")).toBeNull();
    },
  );
  it("exposes the locked access state before connecting", () => {
    render(<App gateways={gateways(createGateway())} />);

    expect(screen.getByRole("heading", { name: "Choisir l’agent" })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Token dashboard").type).toBe(
      "password",
    );
    expect(screen.getByText("VERROUILLÉE")).toBeTruthy();
  });

  it("announces loading while the durable state is pending", async () => {
    const never = new Promise<AgentStateView>(() => undefined);
    render(
      <App
        gateways={gateways(createGateway({ loadState: async () => never }))}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));

    expect(screen.getByText("CHARGEMENT")).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Voir la démo" })
        .disabled,
    ).toBe(true);
  });

  it("returns to access with an explicit error after a failed request", async () => {
    const failure = new DashboardRequestError({
      code: "INVALID_CREDENTIAL",
      retryable: false,
    });
    render(
      <App
        gateways={gateways(
          createGateway({ loadState: async () => Promise.reject(failure) }),
        )}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));

    expect((await screen.findByRole("alert")).textContent).toContain("INVALID_CREDENTIAL");
    expect(screen.getByText("VERROUILLÉE")).toBeTruthy();
  });

  it("keeps a live start blocked until explicit confirmation", async () => {
    const command = vi.fn<DashboardGateway["command"]>(
      async (_agentName, directCommand, configuration?: StartConfiguration) =>
        directCommand === "start"
          ? {
              ...stoppedAgent(),
              enabled: true,
              phase: "waiting",
              configuration: configuration === undefined ? null : {
                ...configuration,
                intervalSeconds: configuration.intervalSeconds ?? LIVE_TRADING_POLICY.intervalSeconds,
              },
            }
          : stoppedAgent(),
    );
    render(<App gateways={gateways(createGateway({ command }))} />);

    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    await screen.findByRole("heading", { name: "Piloter la boucle" });
    await userEvent.selectOptions(screen.getByLabelText("Exécution"), "live");

    const start = screen.getByRole("button", { name: "Démarrer l’agent" });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("Confirmer en saisissant LIVE"), "LIVE");
    expect((start as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(start);

    await waitFor(() => expect(command).toHaveBeenCalledTimes(1));
    expect(command.mock.calls[0]?.[1]).toBe("start");
    expect(command.mock.calls[0]?.[2]).toMatchObject({
      executionMode: "live",
      timeframe: LIVE_TRADING_POLICY.timeframe,
    });
  });

  it("renders the read-only pnl projection with protection badges", async () => {
    const startedAt = Date.UTC(2026, 7, 26, 12);
    const active = {
      ...stoppedAgent(),
      enabled: true,
      phase: "waiting" as const,
    };
    const pnlHistory: PnlHistoryView = {
      equityCurve: [
        { t: startedAt - 600_000, equity: 6_401.5, valuation: testValuation(startedAt - 600_000, 6_401.5, 60_000) },
        { t: startedAt - 300_000, equity: 6_501.5, valuation: testValuation(startedAt - 300_000, 6_501.5, 61_000) },
        { t: startedAt, equity: 6_611.5, valuation: testValuation(startedAt, 6_611.5, 62_000) },
      ],
      cycles: [
        {
          cycleId: "cycle-buy",
          productId: "BTC-USD",
          triggeredAt: startedAt - 300_000,
          completedAt: startedAt - 296_000,
          outcome: "ORDER_CONFIRMED",
          marketPrice: 60_000,
          valuation: testValuation(startedAt - 296_000, 6_501.5, 60_000),
          side: "BUY",
          quantity: 0.1,
          fillPrice: 60_060,
          fee: 1.5,
          realizedPnl: null,
          slippageBps: 10,
        },
        {
          cycleId: "cycle-hold",
          triggeredAt: startedAt,
          completedAt: null,
          outcome: "NO_ACTION",
          marketPrice: 61_000,
          valuation: testValuation(startedAt, 6_611.5, 61_000),
          side: null,
          quantity: null,
          fillPrice: null,
          fee: null,
          realizedPnl: null,
          slippageBps: null,
        },
      ],
      openPosition: { quantity: 0.1, averagePrice: 60_098.5 },
      protection: {
        stopLossPrice: 58_000,
        takeProfitPrice: 63_000,
        protectiveOrderConfirmed: true,
      },
    };
    render(
      <App
        gateways={gateways(
          createGateway({
            loadState: async () => active,
            loadPnlHistory: async () => pnlHistory,
          }),
        )}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    await screen.findByRole("heading", { name: "Piloter la boucle" });

    expect(screen.getByText("PERFORMANCE")).toBeTruthy();
    expect(
      screen.getByRole("group", { name: "Position et protections" }).textContent,
    ).toContain("STOP 58\u202f000,00\u00a0$US");
    expect(
      screen.getByRole("group", { name: "Position et protections" }).textContent,
    ).toContain("TAKE-PROFIT 63\u202f000,00\u00a0$US");
    expect(screen.getByRole("img", { name: "Courbe d’équité" })).toBeTruthy();
    expect(screen.getByText("Historique chargé · 1 exécution sur 2 cycles")).toBeTruthy();
    expect(screen.getByText("Portefeuille")).toBeTruthy();
    expect(screen.getByText("BTC/USD")).toBeTruthy();
    expect(screen.getByText("cycle-buy")).toBeTruthy();
    expect(screen.queryByTitle("Prix de marque actuel")).toBeNull();
    expect(screen.getByText("Slippage")).toBeTruthy();
    expect(screen.getByText("+10,00 bps")).toBeTruthy();
  });

  it("uses only observed values across a 50-cycle window and never bridges missing candles", async () => {
    const summary = portfolioSummary();
    if (summary.kind !== "portfolio") throw new Error("expected multi-product fixture");
    const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"];
    const active = {
      ...stoppedAgent(),
      portfolioSummary: {
        ...summary,
        products: products.map((productId) => ({ ...summary.products[0]!, productId })),
      },
    };
    const rows = Array.from({ length: 50 }, (_, index) => {
      const slot = Math.floor(index / products.length);
      // The window combines older fills with recent cycles. Two complete closes are absent.
      const close = Date.UTC(2026, 11, 13, 9) + (slot + (slot >= 7 ? 2 : 0)) * 300_000;
      const triggeredAt = close + (index % products.length) * 1_000;
      return {
        cycleId: `cycle-${index}`, productId: products[index % products.length]!,
        triggeredAt, completedAt: triggeredAt + 500,
        outcome: index < 25 ? "ORDER_CONFIRMED" : "NO_ACTION",
        artifactsJson: JSON.stringify({
          market: {
            candles: [{ close: 100 }],
            valuationMark: index === 0 ? undefined : {
              price: 100, source: "HYPERLIQUID_CANDLE_CLOSE", timeframe: "FIVE_MINUTE",
              candleClosedAt: close, maxMarketStalenessMs: 60_000,
            },
          },
          order: index < 25 ? { side: slot % 2 === 0 ? "BUY" : "SELL", quantity: 1 } : undefined,
        }),
      };
    });
    const orders = rows.slice(0, 25).map(({ cycleId }, index) => {
      const slot = Math.floor(index / products.length);
      const opening = slot % 2 === 0;
      const flatCash = 10_000 - Math.floor(slot / 2) * 0.4;
      return {
        clientOrderId: `order-${index}`, cycleId, status: "CONFIRMED",
        executionJson: JSON.stringify({
          status: "CONFIRMED",
          portfolio: opening
            ? { cash: flatCash - 100.2, positionQuantity: 1, averagePrice: 100.2 }
            : { cash: flatCash - 0.4, positionQuantity: 0, averagePrice: 0 },
          fill: { price: opening ? 100.1 : 99.9, fee: 0.1, quantity: 1 },
          realizedPnl: opening ? null : -0.4,
        }),
      };
    });
    const history = parsePnlHistory(projectDashboardPnlHistory(rows, orders, 50));
    render(<App gateways={gateways(createGateway({
      loadState: async () => active, loadPnlHistory: async () => history,
    }))} />);
    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    const chart = await screen.findByRole("img", { name: "Courbe d’équité" });
    const metrics = () => Array.from(document.querySelectorAll(".kpi-cell strong"), (el) =>
      el.textContent?.replace(/\s/g, " "),
    );
    expect(metrics()).toEqual(["25", "-4,80 $US", "2,50 $US", "10,00 bps"]);
    expect(screen.getByText(/25 exécutions sur 50 cycles/)).toBeTruthy();
    expect(screen.getByText(/24 mesures/)).toBeTruthy();
    expect(chart.querySelector(".line")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: "BTC (7)" }));
    expect(chart.querySelector(".line")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
    expect(metrics()).toEqual(["7", "-1,20 $US", "0,70 $US", "10,00 bps"]);
  });

  it.each([
    { value: null, amounts: ["1", "—", "—", "—"] },
    { value: 0, amounts: ["1", "0,00 $US", "0,00 $US", "0,00 bps"] },
  ])("distinguishes missing from measured mono-product values ($value)", async ({ value, amounts }) => {
    const fill = {
      cycleId: "closing", triggeredAt: 300_000, completedAt: 301_000,
      outcome: "ORDER_CONFIRMED", marketPrice: 100, valuation: null, side: "SELL",
      quantity: 1, fillPrice: 100, fee: value, realizedPnl: value, slippageBps: value,
    };
    const history = parsePnlHistory({ ...emptyPnlHistory(), cycles: [fill] });
    render(<App gateways={gateways(createGateway({ loadPnlHistory: async () => history }))} />);
    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    await screen.findByText("PERFORMANCE");
    expect(Array.from(document.querySelectorAll(".kpi-cell strong"), (el) =>
      el.textContent?.replace(/\s/g, " "),
    )).toEqual(amounts);
  });

  it("does not substitute BTC prices or indicators for an unmarked ETH position", async () => {
    const summary = portfolioSummary();
    if (summary.kind !== "portfolio") throw new Error("expected multi-product fixture");
    const eth = {
      ...summary.products[1]!, positionQuantity: 1, averagePrice: 100,
      valuation: { ...testValuation(summary.asOf, null, null), exposureQuality: "unavailable" as const, exposureNotional: null },
      grossExposure: null, exposureQuality: "unavailable" as const,
    };
    const active: AgentStateView = {
      ...stoppedAgent(),
      enabled: true,
      indicators: { emaFast: 62_000, emaSlow: 61_000, rsi: 51, atr: 1, macd: 0 },
      paperValuation: { ok: true, value: summary.products[0]!.valuation },
      lastCycle: { cycleId: "btc", outcome: "ORDER_CONFIRMED", marketPrice: 62_000, signalCount: 1, completedAt: summary.asOf },
      protectionsByProduct: { "ETH-USD": { stopLossPrice: 97, takeProfitPrice: 110, protectiveOrderConfirmed: false } },
      portfolioSummary: {
        ...summary,
        products: [summary.products[0]!, eth],
        consolidated: { ...summary.consolidated, equity: null, grossExposure: null, exposureQuality: "unavailable" },
      },
    };
    render(<App gateways={gateways(createGateway({ loadState: async () => active }))} />);
    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    await userEvent.click(await screen.findByRole("button", { name: "ETH (0)" }));
    expect(screen.getByTitle("Prix moyen d'entrée")).toBeTruthy();
    expect(screen.queryByTitle("Prix de marque actuel")).toBeNull();
    expect(screen.getByText("Aucun snapshot calculé.")).toBeTruthy();
    expect(screen.queryByText(/Ordre confirmé sur ETH/)).toBeNull();
    expect(screen.getByText("Position ouverte · ETH-USD").nextElementSibling?.textContent).toBe("—");
  });

  it("returns no extrema for an empty or entirely unpriced equity curve", () => {
    const empty = { count: 0, min: null, max: null, last: null, line: "", area: "", markers: [] };
    const point = { t: 301_000, equity: null, valuation: testValuation(301_000, null, null) };
    expect(equityGeometry([])).toEqual(empty);
    expect(equityGeometry([point])).toEqual(empty);
    expect(equityGeometry([{ ...point, equity: 0 }])).toMatchObject({ count: 1, min: 0, max: 0 });
  });

  it("uses the last observation per pair and close even if polls arrive out of order", () => {
    const point = (productId: string, ageMs: number, equity: number | null) => {
      const t = 300_000 + ageMs;
      return {
        productId, t, equity,
        valuation: { ...testValuation(t, equity, 100), candleClosedAt: 300_000, ageMs },
      };
    };
    const btc = point("BTC-USD", 1_000, 100);
    const eth = point("ETH-USD", 2_000, 200);
    const latest = point("BTC-USD", 61_000, 105);
    const pairs = ["BTC-USD", "ETH-USD"];
    expect(consolidatedEquity([latest, eth, btc], pairs)).toMatchObject([{ t: 300_000, equity: 305 }]);
    expect(consolidatedEquity([btc, latest], pairs)).toMatchObject([{ equity: null }]);
    expect(consolidatedEquity([btc, eth, point("BTC-USD", 61_000, null)], pairs))
      .toMatchObject([{ equity: null }]);
    const mismatched = { ...latest, valuation: { ...latest.valuation, timeframe: "ONE_MINUTE" } };
    expect(consolidatedEquity([btc, eth, mismatched], pairs)).toMatchObject([{ equity: null }]);
  });

  it("breaks consolidated equity across missing closes and scopes the window to the selected pair", async () => {
    const active = { ...stoppedAgent(), portfolioSummary: portfolioSummary() };
    const point = (productId: string, close: number, equity: number | null) => {
      const ageMs = productId === "BTC-USD" ? 1_000 : 3_000;
      const t = close + ageMs;
      return {
        productId, t, equity,
        valuation: { ...testValuation(t, equity, 100), candleClosedAt: close, ageMs },
      };
    };
    const fill = (productId: string, realizedPnl: number, fee: number) => ({
      productId, cycleId: productId, triggeredAt: 300_000, completedAt: 301_000,
      outcome: "ORDER_CONFIRMED", marketPrice: 100, valuation: null, side: "SELL" as const,
      quantity: 1, fillPrice: 100, fee, realizedPnl, slippageBps: 0,
    });
    const history: PnlHistoryView = {
      ...emptyPnlHistory(),
      equityCurve: [
        point("BTC-USD", 300_000, 99),
        point("BTC-USD", 600_000, 100), point("ETH-USD", 600_000, 200),
        point("ETH-USD", 600_000, 200),
        point("BTC-USD", 900_000, 101), point("ETH-USD", 900_000, 201),
        point("BTC-USD", 1_200_000, 102), point("ETH-USD", 1_200_000, null),
        point("BTC-USD", 1_500_000, 103), point("ETH-USD", 1_500_000, 203),
        point("BTC-USD", 1_800_000, 104), point("ETH-USD", 1_800_000, 204),
        point("BTC-USD", 2_100_000, 105),
      ],
      cycles: [fill("BTC-USD", 2, 0.1), fill("ETH-USD", 5, 0.25)],
    };
    render(<App gateways={gateways(createGateway({
      loadState: async () => active, loadPnlHistory: async () => history,
    }))} />);
    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    const chart = await screen.findByRole("img", { name: "Courbe d’équité" });
    expect(screen.getByText("4 POINTS")).toBeTruthy();
    expect(screen.getByText(/Min 300,00/)).toBeTruthy();
    expect(screen.getByText(/Max 308,00/)).toBeTruthy();
    expect(screen.getByText("Dernier —")).toBeTruthy();
    expect(screen.getByText(/Clôtures incomplètes/)).toBeTruthy();
    expect(chart.querySelector(".line")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
    expect(screen.getByText("Historique chargé · 2 exécutions sur 2 cycles")).toBeTruthy();
    expect(screen.getByText(/7,00 \$US/)).toBeTruthy();
    expect(screen.getByText(/0,35 \$US/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "BTC (1)" }));
    expect(screen.getByText("7 POINTS")).toBeTruthy();
    expect(screen.queryByText(/Clôtures incomplètes/)).toBeNull();
    expect(screen.getByText("Historique chargé · 1 exécution sur 1 cycle")).toBeTruthy();
    expect(screen.getByText(/Min 99,00/)).toBeTruthy();
    expect(screen.getByText(/Max 105,00/)).toBeTruthy();
  });

  it("does not seed a missing pair with current cash or an undated valuation", async () => {
    const active = { ...stoppedAgent(), portfolioSummary: portfolioSummary() };
    const t = 301_000;
    const btc = { t, productId: "BTC-USD", equity: 120, valuation: testValuation(t, 120, 100) };
    const history: PnlHistoryView = {
      ...emptyPnlHistory(),
      equityCurve: [
        btc, btc,
        { t, productId: "ETH-USD", equity: 140, valuation: testValuation(t, 140, null) },
        { ...btc, t: 601_000, valuation: testValuation(601_000, 120, 101) },
      ],
    };
    render(<App gateways={gateways(createGateway({
      loadState: async () => active, loadPnlHistory: async () => history,
    }))} />);
    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    expect(await screen.findByText("0 POINTS")).toBeTruthy();
    expect(screen.getByText(/Clôtures incomplètes/)).toBeTruthy();
    expect(screen.queryByRole("img", { name: "Courbe d’équité" })).toBeNull();
  });

  it("shows an unprotected open position as fail-closed", async () => {
    const active = {
      ...stoppedAgent(),
      enabled: true,
      phase: "waiting" as const,
    };
    const pnlHistory: PnlHistoryView = {
      equityCurve: [],
      cycles: [],
      openPosition: { quantity: 0.1, averagePrice: 60_098.5 },
      protection: null,
    };
    render(
      <App
        gateways={gateways(
          createGateway({
            loadState: async () => active,
            loadPnlHistory: async () => pnlHistory,
          }),
        )}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    await screen.findByRole("heading", { name: "Piloter la boucle" });

    expect(screen.getByText("NON PROTÉGÉ")).toBeTruthy();
    expect(screen.getByText("Aucun point d’équité.")).toBeTruthy();
  });

  it("renders the read-only portfolio view with quiescent products visible", async () => {
    const active = {
      ...stoppedAgent(),
      enabled: true,
      phase: "waiting" as const,
      // dao #34 : la hiérarchie portefeuille est portée par l'état `/state`.
      portfolioSummary: portfolioSummary(),
    };
    render(
      <App gateways={gateways(createGateway({ loadState: async () => active }))} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    await screen.findByRole("heading", { name: "Piloter la boucle" });

    expect(screen.getByText("PORTEFEUILLE")).toBeTruthy();
    // Produit actif : phase machine et exposition vs plafond affichées.
    expect(screen.getByText("BTC-USD")).toBeTruthy();
    expect(screen.getByText("ACTIF")).toBeTruthy();
    expect(screen.getAllByText("EXPOSITION").length).toBe(3);
    // Produit quiescent (INV-P3) : visible, jamais masqué.
    expect(screen.getByText("ETH-USD")).toBeTruthy();
    expect(screen.getByText("SUSPENDU")).toBeTruthy();
    // Agrégat consolidé : garde-fous côte à côte, kill switch au repos.
    expect(screen.getByText("Garde-fous du portefeuille")).toBeTruthy();
    expect(screen.getByText("EXPOSITION CONSOLIDÉE")).toBeTruthy();
    expect(screen.getByText("PLAFOND PERTE JOUR")).toBeTruthy();
    expect(screen.queryByText("KILL SWITCH ENGAGÉ")).toBeNull();
    expect(screen.getAllByText(/Dernier cycle :/).length).toBe(2);
  });

  it("keeps the mono-product screen unchanged for a single-product answer", async () => {
    const active = {
      ...stoppedAgent(),
      enabled: true,
      phase: "waiting" as const,
    };
    render(
      <App gateways={gateways(createGateway({ loadState: async () => active }))} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    await screen.findByRole("heading", { name: "Piloter la boucle" });

    expect(screen.queryByText("PORTEFEUILLE")).toBeNull();
    expect(screen.queryByText("Garde-fous du portefeuille")).toBeNull();
  });

  it("requires confirmation before exposing the kill command", async () => {
    const command = vi.fn<DashboardGateway["command"]>(async () => stoppedAgent());
    const active = {
      ...stoppedAgent(),
      enabled: true,
      phase: "waiting" as const,
    };
    render(
      <App
        gateways={gateways(createGateway({ loadState: async () => active, command }))}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    await userEvent.click(await screen.findByRole("button", { name: "Kill switch" }));

    expect(
      screen.getByRole("alertdialog", { name: "Engager le kill switch ?" }),
    ).toBeTruthy();
    expect(command).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(command).not.toHaveBeenCalled();
  });
});

type WalletRequest = { readonly method: string };

const installWalletProvider = (
  responses: Partial<Record<"eth_requestAccounts" | "eth_chainId", unknown>> = {},
  reject?: { code: number },
): { readonly events: Map<string, Set<(payload: unknown) => void>> } => {
  const events = new Map<string, Set<(payload: unknown) => void>>();
  const provider = {
    request: async (args: WalletRequest) => {
      if (reject !== undefined && args.method === "eth_requestAccounts") {
        throw Object.assign(new Error("user rejected"), { code: reject.code });
      }
      return responses[args.method as "eth_requestAccounts"] ?? (args.method === "eth_chainId" ? "0x2105" : []);
    },
    on: (name: string, listener: (payload: unknown) => void) => {
      const set = events.get(name) ?? new Set();
      set.add(listener);
      events.set(name, set);
    },
    removeListener: (name: string, listener: (payload: unknown) => void) => {
      events.get(name)?.delete(listener);
    },
  };
  (globalThis as { ethereum?: unknown }).ethereum = provider;
  return { events };
};

const ADDRESS = "0x1111111111111111111111111111111111111111";

describe("wallet base", () => {
  it("signale l'absence de provider sans lever d'exception", async () => {
    render(<App gateways={gateways(createGateway())} />);

    await userEvent.click(
      screen.getByRole("button", { name: "Connecter le wallet" }),
    );

    expect(screen.getByText("WALLET_PROVIDER_UNAVAILABLE")).toBeTruthy();
  });

  it("connecte le wallet sur Base et verrouille les perpétuels", async () => {
    installWalletProvider({
      eth_requestAccounts: ["0x1111111111111111111111111111111111111111"],
      eth_chainId: "0x2105",
    });
    render(<App gateways={gateways(createGateway())} />);

    await userEvent.click(
      screen.getByRole("button", { name: "Connecter le wallet" }),
    );

    await waitFor(() =>
      expect(screen.getByText("CONNECTÉ · 8453")).toBeTruthy(),
    );
    expect(screen.getByText("0x1111…1111")).toBeTruthy();
    expect(
      screen.getByText("PERPÉTUELS : VERROUILLÉS · ADMISSION FERMÉE"),
    ).toBeTruthy();
  });

  it("affiche un mauvais réseau quand la chaîne n'est pas Base", async () => {
    installWalletProvider({
      eth_requestAccounts: ["0x1111111111111111111111111111111111111111"],
      eth_chainId: "0x1",
    });
    render(<App gateways={gateways(createGateway())} />);

    await userEvent.click(
      screen.getByRole("button", { name: "Connecter le wallet" }),
    );

    await waitFor(() =>
      expect(screen.getByText("MAUVAIS RÉSEAU")).toBeTruthy(),
    );
    expect(screen.getByText("PERPÉTUELS : MAUVAIS RÉSEAU")).toBeTruthy();
  });

  it("convertit un refus utilisateur en erreur typée retryable", async () => {
    installWalletProvider({}, { code: 4001 });
    render(<App gateways={gateways(createGateway())} />);

    await userEvent.click(
      screen.getByRole("button", { name: "Connecter le wallet" }),
    );

    expect(await screen.findByText("WALLET_REQUEST_REJECTED")).toBeTruthy();
  });

  it("revient à hors ligne sur la révocation des comptes", async () => {
    const { events } = installWalletProvider({
      eth_requestAccounts: [ADDRESS],
      eth_chainId: "0x2105",
    });
    render(<App gateways={gateways(createGateway())} />);

    await userEvent.click(
      screen.getByRole("button", { name: "Connecter le wallet" }),
    );
    await screen.findByText("CONNECTÉ · 8453");

    for (const listener of events.get("accountsChanged") ?? []) {
      listener([]);
    }

    await waitFor(() =>
      expect(screen.getByText("PERPÉTUELS : WALLET NON CONNECTÉ")).toBeTruthy(),
    );
    expect(screen.getByRole("button", { name: "Connecter le wallet" })).toBeTruthy();
  });
});

describe("perp order form", () => {
  it("prépare, confirme et affiche l'issue de l'ordre perp", async () => {
    const submitPerpOrder = vi.fn(async (
      _agentName: string,
      body: { readonly clientOrderId: string },
    ) => ({
      status: "SETTLED" as const,
      outcome: "ACCEPTED" as const,
      clientOrderId: body.clientOrderId,
    }));
    const gateway = {
      ...createGateway(),
      submitPerpOrder,
    };
    render(
      <App gateways={{ createHttp: () => gateway, createDemo: () => gateway }} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Voir la démo" }));
    await screen.findByRole("heading", { name: "Piloter la boucle" });

    await userEvent.click(
      screen.getByRole("button", { name: "Préparer l'ordre" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: /Confirmer BUY/ }),
    );

    await waitFor(() =>
      expect(screen.getByText(/ORDRE ACCEPTED/)).toBeTruthy(),
    );
    expect(submitPerpOrder).toHaveBeenCalledOnce();
    const call = submitPerpOrder.mock.calls[0] as unknown as [
      string,
      { intent: { productId: string; leverage: number }; gate: { dailyPnl: number } },
    ];
    expect(call[1].intent.productId).toBe("BTC-PERP");
    expect(call[1].intent.leverage).toBe(1);
    expect(call[1].gate).toEqual({ dailyPnl: 0 });

    await userEvent.click(screen.getByRole("button", { name: "Nouvel ordre" }));
    expect(
      screen.getByRole("button", { name: "Préparer l'ordre" }),
    ).toBeTruthy();
  });

  it("permet l'observation en lecture seule sans token tout en bloquant les actions de trading", async () => {
    const command = vi.fn<DashboardGateway["command"]>(async () => stoppedAgent());
    const active = {
      ...stoppedAgent(),
      enabled: true,
      phase: "waiting" as const,
    };
    render(
      <App
        gateways={gateways(createGateway({ loadState: async () => active, command }))}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Observer sans token (lecture seule)" }),
    );
    await screen.findByRole("heading", { name: "Piloter la boucle" });

    expect(screen.getByText("LECTURE SEULE")).toBeTruthy();
    expect(
      screen.getByText(/Mode lecture seule actif/),
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Exécuter maintenant" }).disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Arrêter" }).disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Kill switch" }).disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Préparer l'ordre" }).disabled,
    ).toBe(true);
    expect(command).not.toHaveBeenCalled();
  });
});

describe("multi-agent target selection", () => {
  it("sélectionne p7-daily--multi via les préréglages puis bascule en session lecture seule", async () => {
    const loadState = vi.fn(async (_agentName: string) => ({
      ...stoppedAgent(),
      enabled: true,
      phase: "waiting" as const,
    }));
    const gateway = createGateway({ loadState });
    render(<App gateways={gateways(gateway)} />);

    await userEvent.click(
      screen.getByRole("button", { name: "p7-daily--multi" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Voir la démo" }),
    );
    await screen.findByRole("heading", { name: "Piloter la boucle" });
    expect(loadState).toHaveBeenCalledWith("p7-daily--multi");
    expect(screen.getByText(/~\/dodash · p7-daily--multi ·/)).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Fermer la session" }));
    await screen.findByRole("heading", { name: "Choisir l’agent" });
    await userEvent.click(
      screen.getByRole("button", { name: "p7-daily--multi" }),
    );
    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "Cible" }).value,
    ).toBe("p7-daily--multi");

    await userEvent.click(
      screen.getByRole("button", { name: "Observer sans token (lecture seule)" }),
    );
    await screen.findByRole("heading", { name: "Piloter la boucle" });
    expect(loadState).toHaveBeenCalledWith("p7-daily--multi");
    expect(screen.getByText(/~\/dodash · p7-daily--multi ·/)).toBeTruthy();

    await userEvent.click(
      screen.getByRole("button", { name: "btc-usd--multi" }),
    );
    await waitFor(() =>
      expect(loadState).toHaveBeenCalledWith("btc-usd--multi"),
    );
    expect(screen.getByText(/~\/dodash · btc-usd--multi ·/)).toBeTruthy();
    expect(screen.getByText("LECTURE SEULE")).toBeTruthy();
  });

  it("initialise la cible depuis ?agent=p7-daily--multi en mode démo automatique", async () => {
    const loadState = vi.fn(async () => stoppedAgent());
    const gateway = createGateway({ loadState });
    const originalHref = globalThis.location.href;
    globalThis.history.replaceState(null, "", "?demo=1&agent=p7-daily--multi");
    try {
      render(
        <App gateways={{ createHttp: () => gateway, createDemo: () => gateway }} />,
      );
      await screen.findByRole("heading", { name: "Piloter la boucle" });
      expect(loadState).toHaveBeenCalledWith("p7-daily--multi");
      expect(screen.getByText(/~\/dodash · p7-daily--multi ·/)).toBeTruthy();
    } finally {
      globalThis.history.replaceState(null, "", originalHref);
    }
  });
});
