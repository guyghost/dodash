import type { ControlPermissions } from "@dodash/models";
import { describe, expect, it, vi } from "vitest";

import { parseAgentConfiguration, parseMultiProductAgentConfiguration } from "../src/configuration.js";
import { createTradingMachineSession } from "../src/machine-session.js";
import {
  createPortfolioMachineSession,
  initialProductRuntime,
  projectDurablePaperBook,
  projectPortfolioSessionSummary,
  type PortfolioSessionState,
} from "../src/portfolio-runtime.js";
import { INITIAL_AGENT_STATE, type TradingAgentState } from "../src/state.js";
import { TradingAgent } from "../src/trading-agent.js";

vi.mock("agents", () => ({ Agent: class {} }));

const permissions: ControlPermissions = { canControl: true, canTrade: true };

const multi = () => {
  const parsed = parseMultiProductAgentConfiguration({
    products: [{ productId: "BTC-USD" }, { productId: "ETH-USD" }],
    portfolioRisk: { maxGrossExposure: 20_000, maxDailyLoss: 1_000 },
    initialCapital: 10_000,
  });
  if (!parsed.ok) throw new Error(parsed.error.code);
  return parsed.value;
};

const stoppedMachine = (lastDecisionCandleClosedAt: number | null = null) => {
  const session = createTradingMachineSession({
    agentId: "btc-usd-paper",
    strategyIds: ["breakout", "ema-cross", "rsi-reversion"],
    maxMarketStalenessMs: 7_200_000,
    ...(lastDecisionCandleClosedAt === null ? {} : { lastDecisionCandleClosedAt }),
  });
  const record = session.record;
  session.stop();
  return record;
};

const openSession = (): PortfolioSessionState => {
  const configuration = multi();
  const orchestrator = createPortfolioMachineSession({
    products: configuration.products.map((slot) => slot.productId),
    limits: configuration.portfolioRisk ?? { maxGrossExposure: 20_000, maxDailyLoss: 1_000 },
  });
  orchestrator.send({ type: "PORTFOLIO_STARTED" });
  const portfolio = orchestrator.record;
  orchestrator.stop();
  const btc = initialProductRuntime(stoppedMachine(1_762_560_000_000), configuration.initialCapital);
  const eth = initialProductRuntime(stoppedMachine(1_762_560_000_000), configuration.initialCapital);
  return {
    configuration,
    portfolio,
    products: {
      "BTC-USD": {
        ...btc,
        portfolio: { cash: 11_050, positionQuantity: 0.1288, averagePrice: 84_200 },
      },
      "ETH-USD": {
        ...eth,
        portfolio: { cash: 10_050, positionQuantity: 4.4347, averagePrice: 2_450 },
      },
    },
  };
};

const startBody = () => ({
  products: [{ productId: "BTC-USD" }, { productId: "ETH-USD" }],
  portfolioRisk: { maxGrossExposure: 20_000, maxDailyLoss: 1_000 },
  initialCapital: 10_000,
});

type Shell = {
  state: TradingAgentState;
  queries: string[];
  onStart(): Promise<void>;
  startAgent(
    input: unknown,
    permissions: ControlPermissions,
  ): Promise<{ ok: boolean; error?: { code: string } }>;
  startPortfolioAgent(
    input: unknown,
    permissions: ControlPermissions,
  ): Promise<{ ok: boolean; error?: { code: string } }>;
  resetPortfolioAgent(
    permissions: ControlPermissions,
  ): Promise<{ ok: boolean; error?: { code: string } }>;
  scheduledTick(): Promise<void>;
  stopAgent(
    permissions: ControlPermissions,
  ): Promise<{ ok: boolean; error?: { code: string } }>;
};

const shell = (
  state: TradingAgentState,
  rows: () => readonly { session_json: string; book_json: string }[],
): Shell =>
  Object.assign(Object.create(TradingAgent.prototype), {
    name: "btc-usd-paper",
    state,
    queries: [] as string[],
    ctx: { storage: { transactionSync: <T>(run: () => T) => run() } },
    env: {},
    setState(next: TradingAgentState) {
      this.state = next;
    },
    ensureTradingPersistenceSchema() {},
    sql(strings: TemplateStringsArray) {
      const text = strings.join(" ");
      this.queries.push(text);
      return text.includes("SELECT") ? rows() : [];
    },
    runPortfolio: async () => undefined,
    runCurrent: async () => undefined,
    cancelSchedule: async () => undefined,
    ensureIntervalSchedule: async () => ({ id: "schedule", intervalSeconds: 3600 }),
  }) as Shell;

const quantities = (state: TradingAgentState) =>
  ["BTC-USD", "ETH-USD"].map((productId) => ({
    productId,
    cash: state.portfolioSession?.products[productId]?.portfolio.cash,
    positionQuantity: state.portfolioSession?.products[productId]?.portfolio.positionQuantity,
  }));

describe("paper book survives deploy and restart", () => {
  it("reloads balances and positions when the state blob was reset to the initial agent state", async () => {
    const session = openSession();
    const agent = shell(INITIAL_AGENT_STATE, () => [
      {
        session_json: JSON.stringify(session),
        book_json: JSON.stringify(projectDurablePaperBook(session)),
      },
    ]);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await agent.onStart();
      expect(quantities(agent.state)).toEqual([
        { productId: "BTC-USD", cash: 11_050, positionQuantity: 0.1288 },
        { productId: "ETH-USD", cash: 10_050, positionQuantity: 4.4347 },
      ]);
      expect(log.mock.calls.some((call) => String(call[0]).includes("portfolio.reset"))).toBe(false);
    } finally {
      log.mockRestore();
    }
  });

  it("keeps the book when trading is started again and does not emit a reset", async () => {
    const session = openSession();
    const agent = shell(
      { ...INITIAL_AGENT_STATE, portfolioSession: session, enabled: false },
      () => [],
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const result = await agent.startPortfolioAgent(startBody(), permissions);
      expect(result.ok).toBe(true);
      expect(quantities(agent.state)).toEqual([
        { productId: "BTC-USD", cash: 11_050, positionQuantity: 0.1288 },
        { productId: "ETH-USD", cash: 10_050, positionQuantity: 4.4347 },
      ]);
      expect(
        agent.state.portfolioSession?.products["BTC-USD"]?.machine.context.lastDecisionCandleClosedAt,
      ).toBe(1_762_560_000_000);
      expect(log.mock.calls.some((call) => String(call[0]).includes("portfolio.reset"))).toBe(false);
    } finally {
      log.mockRestore();
    }
  });

  it("overlays the durable book when the session JSON is gone but the book row remains", async () => {
    const session = openSession();
    const agent = shell(INITIAL_AGENT_STATE, () => [
      { session_json: "{}", book_json: JSON.stringify(projectDurablePaperBook(session)) },
    ]);
    const result = await agent.startPortfolioAgent(startBody(), permissions);
    expect(result.ok).toBe(true);
    expect(quantities(agent.state)).toEqual([
      { productId: "BTC-USD", cash: 11_050, positionQuantity: 0.1288 },
      { productId: "ETH-USD", cash: 10_050, positionQuantity: 4.4347 },
    ]);
  });

  it("restores the decision watermark from a durable session when memory cannot", async () => {
    const session = openSession();
    const stored = () => [
      {
        session_json: JSON.stringify(session),
        book_json: JSON.stringify(projectDurablePaperBook(session)),
      },
    ];
    const wiped = shell(INITIAL_AGENT_STATE, stored);
    expect(await wiped.startPortfolioAgent(startBody(), permissions)).toMatchObject({
      ok: true,
    });
    expect(
      wiped.state.portfolioSession?.products["BTC-USD"]?.machine.context
        .lastDecisionCandleClosedAt,
    ).toBe(1_762_560_000_000);
    expect(quantities(wiped.state)[0]?.positionQuantity).toBe(0.1288);

    const btc = session.products["BTC-USD"];
    if (btc === undefined) throw new Error("missing BTC sleeve");
    const broken: PortfolioSessionState = {
      ...session,
      products: {
        ...session.products,
        "BTC-USD": { ...btc, machine: { ...btc.machine, value: "not-a-phase" } },
      },
    };
    const disarmed = shell(
      {
        ...INITIAL_AGENT_STATE,
        portfolioSession: broken,
        portfolioRestoreError: "INVALID_PORTFOLIO_SNAPSHOT",
        enabled: false,
      },
      stored,
    );
    expect(await disarmed.startPortfolioAgent(startBody(), permissions)).toMatchObject({
      ok: true,
    });
    expect(
      disarmed.state.portfolioSession?.products["ETH-USD"]?.machine.context
        .lastDecisionCandleClosedAt,
    ).toBe(1_762_560_000_000);
  });

  it("resets balances and positions only on the explicit reset command", async () => {
    const session = openSession();
    const agent = shell(
      { ...INITIAL_AGENT_STATE, portfolioSession: session, enabled: false },
      () => [],
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const result = await agent.resetPortfolioAgent(permissions);
      expect(result.ok).toBe(true);
      expect(quantities(agent.state)).toEqual([
        { productId: "BTC-USD", cash: 10_000, positionQuantity: 0 },
        { productId: "ETH-USD", cash: 10_000, positionQuantity: 0 },
      ]);
      expect(agent.state.portfolioSession?.portfolio.value).toBe("complete");
      expect(agent.state.portfolioSession?.portfolio.context.statuses).toEqual({
        "BTC-USD": "stopped",
        "ETH-USD": "stopped",
      });
      expect(projectPortfolioSessionSummary(agent.state.portfolioSession).ok).toBe(true);
      expect(agent.state.paperBookUnlocked).toBe(true);
      expect(agent.queries.filter((q) => q.includes("INSERT INTO dodash_paper_sessions"))).toHaveLength(1);
      const line = log.mock.calls.map((call) => String(call[0])).find((entry) => entry.includes("portfolio.reset"));
      expect(line).toBeDefined();
      const audit = JSON.parse(line ?? "{}") as {
        event: string;
        explicit: boolean;
        before: { positionQuantity: number }[];
      };
      expect(audit).toMatchObject({ event: "portfolio.reset", explicit: true });
      expect(audit.before.map((position) => position.positionQuantity)).toEqual([0.1288, 4.4347]);
    } finally {
      log.mockRestore();
    }
  });

  it("refuses reset while a sleeve is still active and leaves the book untouched", async () => {
    const session = openSession();
    const waiting = createTradingMachineSession({
      agentId: "btc-usd-paper",
      strategyIds: ["rsi-reversion"],
      maxMarketStalenessMs: 90_000,
    });
    waiting.send({ type: "START_REQUESTED", permissions });
    waiting.send({ type: "SCHEDULE_SUCCEEDED", nextWakeAt: 3_600_000 });
    const active = waiting.record;
    waiting.stop();
    const btc = session.products["BTC-USD"];
    if (btc === undefined) throw new Error("missing BTC sleeve");
    const activeSession: PortfolioSessionState = {
      ...session,
      products: { ...session.products, "BTC-USD": { ...btc, machine: active } },
    };
    const agent = shell(
      { ...INITIAL_AGENT_STATE, portfolioSession: activeSession, enabled: true },
      () => [],
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const result = await agent.resetPortfolioAgent(permissions);
      expect(result).toEqual({ ok: false, error: { code: "INVALID_STATE" } });
      expect(agent.state.portfolioSession?.products["BTC-USD"]?.portfolio.positionQuantity).toBe(0.1288);
      expect(agent.queries.some((q) => q.includes("INSERT INTO dodash_paper_sessions"))).toBe(false);
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("keeps the book and disarms trading when the stored machine cannot be restored", async () => {
    const session = openSession();
    const btc = session.products["BTC-USD"];
    if (btc === undefined) throw new Error("missing BTC sleeve");
    const broken: PortfolioSessionState = {
      ...session,
      products: {
        ...session.products,
        "BTC-USD": { ...btc, machine: { ...btc.machine, value: "not-a-phase" } },
      },
    };
    const agent = shell(
      {
        ...INITIAL_AGENT_STATE,
        portfolioSession: broken,
        enabled: true,
        portfolioRestoreError: null,
      },
      () => [],
    );
    await agent.onStart();
    expect(agent.state.portfolioRestoreError).toBe("INVALID_PORTFOLIO_SNAPSHOT");
    expect(agent.state.enabled).toBe(false);
    expect(agent.state.portfolioSession?.products["ETH-USD"]?.portfolio.positionQuantity).toBe(4.4347);
    expect(agent.state.portfolioSession?.products["BTC-USD"]?.portfolio.positionQuantity).toBe(0.1288);
    expect(agent.queries.some((query) => query.includes("INSERT"))).toBe(false);
  });

  it("leaves a configured single-product runtime in place when a portfolio row still exists", async () => {
    const parsed = parseAgentConfiguration({ productId: "BTC-USD", executionMode: "paper" });
    if (!parsed.ok) throw new Error(parsed.error.code);
    const session = openSession();
    const agent = shell(
      {
        ...INITIAL_AGENT_STATE,
        configuration: parsed.value,
        machine: stoppedMachine(),
        portfolioSession: null,
      },
      () => [
        {
          session_json: JSON.stringify(session),
          book_json: JSON.stringify(projectDurablePaperBook(session)),
        },
      ],
    );
    await agent.onStart();
    expect(agent.state.portfolioSession).toBeNull();
    expect(agent.state.configuration?.productId).toBe("BTC-USD");
  });

  it("refuses start when the durable book cannot be read and does not seed initial capital", async () => {
    const malformed = shell(INITIAL_AGENT_STATE, () => [
      { session_json: "{}", book_json: "{" },
    ]);
    expect(await malformed.startPortfolioAgent(startBody(), permissions)).toEqual({
      ok: false,
      error: { code: "INVALID_STATE" },
    });
    expect(malformed.state.portfolioSession).toBeNull();
    expect(malformed.queries.some((query) => query.includes("INSERT"))).toBe(false);

    const failed = shell(INITIAL_AGENT_STATE, () => {
      throw new Error("sqlite down");
    });
    expect(await failed.startPortfolioAgent(startBody(), permissions)).toEqual({
      ok: false,
      error: { code: "INVALID_STATE" },
    });
    expect(failed.state.portfolioSession).toBeNull();
  });

  it("refuses a single-product start when only the durable book survived a wipe", async () => {
    const session = openSession();
    const agent = shell(INITIAL_AGENT_STATE, () => [
      {
        session_json: "{}",
        book_json: JSON.stringify(projectDurablePaperBook(session)),
      },
    ]);
    const result = await agent.startAgent(
      { productId: "BTC-USD", executionMode: "paper" },
      permissions,
    );
    expect(result).toEqual({ ok: false, error: { code: "INVALID_STATE" } });
    expect(agent.state.machine).toBeNull();
    expect(agent.queries.some((query) => query.includes("DELETE"))).toBe(false);
  });

  it("refuses a single-product start while a portfolio book is still locked", async () => {
    const waiting = createTradingMachineSession({
      agentId: "btc-usd-paper",
      strategyIds: ["rsi-reversion"],
      maxMarketStalenessMs: 90_000,
    });
    waiting.send({ type: "START_REQUESTED", permissions });
    waiting.send({ type: "SCHEDULE_SUCCEEDED", nextWakeAt: 3_600_000 });
    const active = waiting.record;
    waiting.stop();
    const session = openSession();
    const btc = session.products["BTC-USD"];
    if (btc === undefined) throw new Error("missing BTC sleeve");
    const running: PortfolioSessionState = {
      ...session,
      products: { ...session.products, "BTC-USD": { ...btc, machine: active } },
    };
    const agent = shell(
      { ...INITIAL_AGENT_STATE, portfolioSession: running, enabled: true },
      () => [],
    );
    const result = await agent.startAgent(
      { productId: "BTC-USD", executionMode: "paper" },
      permissions,
    );
    expect(result).toEqual({ ok: false, error: { code: "INVALID_STATE" } });
    expect(agent.state.portfolioSession?.products["BTC-USD"]?.portfolio.positionQuantity).toBe(
      0.1288,
    );
    expect(agent.queries.some((query) => query.includes("DELETE"))).toBe(false);
  });

  it("retires the portfolio backup only after an explicit reset unlocks replacement", async () => {
    const locked = shell(
      { ...INITIAL_AGENT_STATE, portfolioSession: openSession(), enabled: false },
      () => [],
    );
    expect(
      await locked.startAgent({ productId: "BTC-USD", executionMode: "paper" }, permissions),
    ).toEqual({ ok: false, error: { code: "INVALID_STATE" } });
    expect(locked.queries.some((query) => query.includes("DELETE"))).toBe(false);
    expect(locked.state.portfolioSession?.products["ETH-USD"]?.portfolio.positionQuantity).toBe(
      4.4347,
    );

    const unlocked = shell(
      {
        ...INITIAL_AGENT_STATE,
        portfolioSession: openSession(),
        enabled: false,
        paperBookUnlocked: true,
      },
      () => [],
    );
    const result = await unlocked.startAgent(
      { productId: "BTC-USD", executionMode: "paper" },
      permissions,
    );
    expect(result.ok).toBe(true);
    expect(unlocked.state.portfolioSession).toBeNull();
    expect(unlocked.queries.some((query) => query.includes("DELETE"))).toBe(true);
  });

  it("stops a session that failed restore without throwing", async () => {
    const session = openSession();
    const btc = session.products["BTC-USD"];
    if (btc === undefined) throw new Error("missing BTC sleeve");
    const broken: PortfolioSessionState = {
      ...session,
      products: {
        ...session.products,
        "BTC-USD": { ...btc, machine: { ...btc.machine, value: "not-a-phase" } },
      },
    };
    const agent = shell(
      {
        ...INITIAL_AGENT_STATE,
        portfolioSession: broken,
        portfolioRestoreError: "INVALID_PORTFOLIO_SNAPSHOT",
        enabled: false,
      },
      () => [],
    );
    const result = await agent.stopAgent(permissions);
    expect(result).toEqual({ ok: true, state: expect.any(Object) });
    expect(agent.state.portfolioSession?.products["BTC-USD"]?.portfolio.positionQuantity).toBe(
      0.1288,
    );
  });

  it("keeps the accepted state when the durable book write fails", () => {
    const session = openSession();
    const agent = shell(
      { ...INITIAL_AGENT_STATE, portfolioSession: session, enabled: false },
      () => [],
    );
    (agent as unknown as { sql: () => never }).sql = () => {
      throw new Error("sqlite down");
    };
    const persist = (
      agent as unknown as {
        persistValidatedPaperSession(next: TradingAgentState): void;
      }
    ).persistValidatedPaperSession.bind(agent);
    expect(() => persist(agent.state)).not.toThrow();
    expect(agent.state.portfolioSession?.products["BTC-USD"]?.portfolio.positionQuantity).toBe(
      0.1288,
    );
  });

  it("does not run a grid wake while restoration is refused", async () => {
    let ran = false;
    const agent = shell(
      {
        ...INITIAL_AGENT_STATE,
        portfolioSession: openSession(),
        portfolioRestoreError: "INVALID_PORTFOLIO_SNAPSHOT",
        enabled: false,
      },
      () => [],
    );
    (agent as unknown as { runPortfolio: () => void }).runPortfolio = () => {
      ran = true;
    };
    await agent.scheduledTick();
    expect(ran).toBe(false);
  });
});
