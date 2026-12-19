import { ok } from "@dodash/domain";
import { describe, expect, it, vi } from "vitest";

import type { AgentConfiguration } from "../src/configuration.js";
import type { OrderSubmission } from "../src/types.js";
import { createTradingCycleEffects } from "../src/trading-effects.js";
import type { TradingEffectsDependencies } from "../src/trading-effects.js";

const paperConfiguration: AgentConfiguration = {
  executionMode: "paper",
  productId: "BTC-USD",
  executionPriceMaxDivergenceBps: 200,
} as AgentConfiguration;

const liveConfiguration: AgentConfiguration = {
  executionMode: "live",
  productId: "BTC-USD",
  executionPriceMaxDivergenceBps: 200,
} as AgentConfiguration;

const baseEnv = {
  INTERNAL_SERVICE_TOKEN: "x".repeat(32),
  CONTROL_API_TOKEN: "control-token",
  MARKET_DATA: {
    fetch: vi.fn(async () =>
      Response.json({
        productId: "BTC-USD",
        price: 100,
        observedAt: 1,
        source: "coinbase",
        cached: false,
      }),
    ),
  },
} as unknown as TradingEffectsDependencies["env"];

const makeDependencies = (
  overrides: Partial<TradingEffectsDependencies> = {},
): TradingEffectsDependencies => ({
  configuration: paperConfiguration,
  env: baseEnv,
  agentName: "test-agent",
  ensureIntervalSchedule: vi.fn(async () => ({ time: 1234 })),
  removeIntervalSchedule: vi.fn(async () => undefined),
  checkpoint: vi.fn(async () => ok(undefined)),
  persistMachine: vi.fn(async () => undefined),
  persistOrderIntent: vi.fn(async () => ok(undefined)),
  submitPaperOrder: vi.fn(async () => ({ status: "CONFIRMED" }) as OrderSubmission),
  submitLiveOrder: vi.fn(async () => ({ status: "CONFIRMED" }) as OrderSubmission),
  submitPerpOrder: vi.fn(async () => ({ status: "CONFIRMED" }) as OrderSubmission),
  reconcilePerpOrder: vi.fn(async () =>
    ok({
      status: "CONFIRMED",
      exchangeOrderId: "perp-x",
      portfolio: { cash: 1000, positionQuantity: 2, averagePrice: 50 },
      fill: null,
    } as OrderSubmission),
  ),
  reconcilePaperOrder: vi.fn(async () => ok({ status: "CONFIRMED" } as OrderSubmission)),
  reconcileLiveOrder: vi.fn(async () => ok({ status: "CONFIRMED" } as OrderSubmission)),
  persistCycle: vi.fn(async () => ok(undefined)),
  loadKnownProtectiveOrderIds: vi.fn(() => ok([])),
  getKillContext: vi.fn(() => null),
  applyKilledAccount: vi.fn(),
  ...overrides,
});

describe("perp reconciliation", () => {
  const jsonResponse = (body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  const perpDependencies = (
    fetchMock: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<Response>>>,
  ) => {
    const deps = makeDependencies() as TradingEffectsDependencies;
    return {
      deps: {
        ...deps,
        configuration: {
          ...deps.configuration,
          executionMode: "perp" as const,
          productId: "BTC-USD",
        },
      } as TradingEffectsDependencies,
      fetchMock,
    };
  };

  const perpEnv = {
    HYPERLIQUID_PERP_TRADING_ENABLED: "true",
    HYPERLIQUID_AGENT_PRIVATE_KEY:
      "0x1111111111111111111111111111111111111111111111111111111111111111",
    HYPERLIQUID_WALLET_ADDRESS: "0x2222222222222222222222222222222222222222",
  };

  it("carries the real accountValue into the daily anchor", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        assetPositions: [
          { position: { coin: "BTC", szi: "0.01", unrealizedPnl: "-30" } },
        ],
        marginSummary: { accountValue: "9500", totalRawUsd: "1000" },
      }),
    );
    const { deps } = perpDependencies(fetchMock);
    Object.assign(deps, { fetch: fetchMock as unknown as typeof fetch });
    Object.assign(deps.env as object, perpEnv);
    const effects = createTradingCycleEffects(deps);

    const reconciliation = await effects.reconcileAccount(
      { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
      42,
    );

    expect(reconciliation).toEqual({
      ok: true,
      value: {
        snapshotId: "perp:test-agent:42",
        observedAt: 42,
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        accountEquity: 9500,
        otherExposureNotional: 1000,
      },
    });
  });

  it("fails closed without retry when the account is unreadable", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ assetPositions: "nope" }),
    );
    const { deps } = perpDependencies(fetchMock);
    Object.assign(deps, { fetch: fetchMock as unknown as typeof fetch });
    Object.assign(deps.env as object, perpEnv);
    const effects = createTradingCycleEffects(deps);

    const reconciliation = await effects.reconcileAccount(
      { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
      42,
    );

    expect(reconciliation.ok).toBe(false);
    if (!reconciliation.ok) {
      expect(reconciliation.error.retryable).toBe(false);
    }
  });
});

describe("createTradingCycleEffects", () => {
  it("reconciles the paper account from portfolio equity", async () => {
    const deps = makeDependencies();
    const effects = createTradingCycleEffects(deps);
    const portfolio = {
      cash: 1000,
      positionQuantity: 2,
      averagePrice: 50,
    };

    const reconciliation = await effects.reconcileAccount(
      portfolio as never,
      42,
    );

    expect(reconciliation).toEqual({
      ok: true,
      value: {
        snapshotId: "paper:test-agent:42",
        observedAt: 42,
        portfolio,
        accountEquity: 1100,
        otherExposureNotional: 0,
      },
    });
  });

  it("maps the interval schedule to the next wake timestamp", async () => {
    const deps = makeDependencies();
    const effects = createTradingCycleEffects(deps);

    const schedule = await effects.ensureSchedule(30);

    expect(schedule).toEqual({ ok: true, value: { nextWakeAt: 1234 } });
    expect(deps.ensureIntervalSchedule).toHaveBeenCalledWith(30);
  });

  it("reports schedule failures as retryable workflow errors", async () => {
    const deps = makeDependencies({
      ensureIntervalSchedule: vi.fn(async () => {
        throw new Error("alarm unavailable");
      }),
    });
    const effects = createTradingCycleEffects(deps);

    const schedule = await effects.ensureSchedule(30);

    expect(schedule).toEqual({
      ok: false,
      error: {
        phase: "schedule",
        code: "SCHEDULE_FAILURE",
        retryable: true,
      },
    });
  });

  it("issues a short-lived paper authorization", async () => {
    const effects = createTradingCycleEffects(makeDependencies());
    const before = Date.now();

    const authorization = await effects.authorize({
      side: "BUY",
    } as never);

    expect(authorization.ok).toBe(true);
    if (authorization.ok) {
      expect(authorization.value.issuedAt).toBeGreaterThanOrEqual(before);
      expect(authorization.value.expiresAt).toBe(
        authorization.value.issuedAt + 60_000,
      );
    }
  });

  it("transmet les preuves d'admission et attend l'annulation durable avant de déprogrammer", async () => {
    const configuration = { ...paperConfiguration, passiveExecution: "NEXT_PRIMARY_CLOSE" as const };
    const deps = makeDependencies({
      configuration,
      submitPaperOrder: vi.fn(async () => ({ status: "LIMIT_ACCEPTED" as const })),
      cancelPassiveOrder: vi.fn(async () => ok(undefined)),
      settlePassiveBeforeDecision: async () => ok({ kind: "WAIT" }),
    });
    const effects = createTradingCycleEffects(deps);
    const artifacts = { cycleId: "test", triggeredAt: 7, passiveExecution: "NEXT_PRIMARY_CLOSE" as const };
    const portfolio = { cash: 0, positionQuantity: 1, averagePrice: 100 };
    const intent = { side: "SELL", quantity: 1, type: "LIMIT", limitPrice: 101 } as never;
    expect(await effects.settlePassiveBeforeDecision?.(artifacts, 8)).toEqual(ok({ kind: "WAIT" }));
    expect(await effects.submitOrder(intent, { status: "APPROVED" } as never, { issuedAt: 1, expiresAt: 9 }, 100, portfolio, 7, artifacts))
      .toEqual({ status: "LIMIT_ACCEPTED" });
    expect(deps.submitPaperOrder).toHaveBeenCalledWith(intent, 100, portfolio, 7, configuration, artifacts);
    expect(await effects.cancelCurrentEffect("permission-revoked")).toEqual(ok(undefined));
    expect(deps.cancelPassiveOrder).toHaveBeenCalledWith("permission-revoked");
    expect(deps.cancelPassiveOrder).toHaveBeenCalledBefore(vi.mocked(deps.removeIntervalSchedule));
  });

  it("ne retire pas l'alarme après une annulation passive incertaine", async () => {
    const failure = { ok: false as const, error: { phase: "persistence" as const, code: "PERSISTENCE_FAILURE" as const, retryable: false } };
    const deps = makeDependencies({
      configuration: { ...paperConfiguration, passiveExecution: "NEXT_PRIMARY_CLOSE" },
      cancelPassiveOrder: async () => failure,
    });
    expect(await createTradingCycleEffects(deps).cancelCurrentEffect("stop")).toEqual(failure);
    expect(deps.removeIntervalSchedule).not.toHaveBeenCalled();
  });

  it("routes order submission to the paper executor", async () => {
    const deps = makeDependencies();
    const effects = createTradingCycleEffects(deps);

    const submission = await effects.submitOrder(
      { side: "BUY" } as never,
      { status: "APPROVED" } as never,
      { issuedAt: 1, expiresAt: 2 } as never,
      100,
      { cash: 1, positionQuantity: 0, averagePrice: 0 } as never,
      7,
    );

    expect(submission).toEqual({ status: "CONFIRMED" });
    expect(deps.submitPaperOrder).toHaveBeenCalledTimes(1);
    expect(deps.submitLiveOrder).not.toHaveBeenCalled();
  });

  it("bypasses execution-price guard on paper position-reducing exits (v10 INV-AR13)", async () => {
    const deps = makeDependencies({
      env: {
        MARKET_DATA: {
          fetch: vi.fn(async () => new Response("rate limited", { status: 429 })),
        },
        INTERNAL_SERVICE_TOKEN: "internal",
      } as never,
    });
    const effects = createTradingCycleEffects(deps);

    // Opening BUY is still blocked when quote is unavailable
    const opening = await effects.submitOrder(
      { side: "BUY", quantity: 1 } as never,
      { status: "APPROVED" } as never,
      { issuedAt: 1, expiresAt: 2 } as never,
      100,
      { cash: 1_000, positionQuantity: 0, averagePrice: 0 },
      7,
    );
    expect(opening.status).toBe("REJECTED");

    // Closing SELL on an open LONG bypasses the guard in paper mode
    const closing = await effects.submitOrder(
      { side: "SELL", quantity: 1 } as never,
      { status: "APPROVED" } as never,
      { issuedAt: 1, expiresAt: 2 } as never,
      100,
      { cash: 900, positionQuantity: 1, averagePrice: 100 },
      8,
    );
    expect(closing).toEqual({ status: "CONFIRMED" });
    expect(deps.submitPaperOrder).toHaveBeenCalledTimes(1);
  });

  it("cancels without a kill switch outside live mode", async () => {
    const deps = makeDependencies();
    const effects = createTradingCycleEffects(deps);

    const cancelled = await effects.cancelCurrentEffect("kill-switch");

    expect(cancelled).toEqual({ ok: true, value: undefined });
    expect(deps.removeIntervalSchedule).toHaveBeenCalledTimes(1);
    expect(deps.getKillContext).not.toHaveBeenCalled();
    expect(deps.applyKilledAccount).not.toHaveBeenCalled();
  });

  it("rejects live reconciliation and authorization when Coinbase settings are unavailable", async () => {
    const deps = makeDependencies({ configuration: liveConfiguration });
    const effects = createTradingCycleEffects(deps);

    const reconciliation = await effects.reconcileAccount(
      { cash: 0, positionQuantity: 0, averagePrice: 0 } as never,
      1,
    );
    const authorization = await effects.authorize({ side: "BUY" } as never);
    const submission = await effects.submitOrder(
      { side: "BUY" } as never,
      { status: "APPROVED" } as never,
      { issuedAt: 1, expiresAt: 2 } as never,
      100,
      { cash: 0, positionQuantity: 0, averagePrice: 0 } as never,
      1,
    );

    expect(reconciliation).toEqual({
      ok: false,
      error: {
        phase: "reconciliation",
        code: "RECONCILIATION_FAILURE",
        retryable: false,
      },
    });
    expect(authorization).toEqual({
      ok: false,
      error: {
        phase: "authorization",
        code: "AUTHENTICATION_FAILURE",
        retryable: false,
      },
    });
    expect(submission).toEqual({
      status: "REJECTED",
      error: {
        phase: "authorization",
        code: "AUTHENTICATION_FAILURE",
        retryable: false,
      },
    });
  });
});
