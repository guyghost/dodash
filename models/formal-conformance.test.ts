import { describe, expect, it } from "vitest";
import { createActor } from "xstate";

import oracle from "./formal/oracle-vectors.json";
import { tradingCycleMachine } from "./trading-cycle.machine.js";
import type {
  RetryLimits,
  TradingCycleEvent,
} from "./trading-cycle.types.js";

describe("Lean 4 formal oracle conformance — tradingCycleMachine", () => {
  it("exposes a non-empty corpus from the pinned Lean 4 toolchain", () => {
    expect(oracle.schemaVersion).toBe(1);
    expect(oracle.toolchain).toMatch(/^leanprover\/lean4:v4\./u);
    expect(oracle.tradingCycleVectors.length).toBeGreaterThanOrEqual(14);
  });

  for (const scenario of oracle.tradingCycleVectors) {
    it(`matches Lean 4 step-by-step trace: ${scenario.id}`, () => {
      const actor = createActor(tradingCycleMachine, {
        input: {
          agentId: scenario.input.agentId,
          strategyIds: ["formal-spec"],
          maxMarketStalenessMs: scenario.input.maxMarketStalenessMs,
          lastDecisionCandleClosedAt: scenario.input.lastDecisionCandleClosedAt,
          retryLimits: scenario.input.retryLimits as RetryLimits,
        },
      }).start();

      for (const [stepIndex, step] of scenario.steps.entries()) {
        actor.send(step.event as TradingCycleEvent);
        const snap = actor.getSnapshot();
        const actual = {
          state: snap.value,
          outcome: snap.context.outcome,
          shutdownMode: snap.context.shutdownMode,
          canControl: snap.context.permissions.canControl,
          canTrade: snap.context.permissions.canTrade,
          cycleId: snap.context.cycleId,
          marketAdmission: snap.context.marketAdmission,
          lastDecisionCandleClosedAt: snap.context.lastDecisionCandleClosedAt,
          clientOrderId: snap.context.clientOrderId,
          exchangeOrderId: snap.context.exchangeOrderId,
          orderMayBeInFlight: snap.context.orderMayBeInFlight,
          authorizationExpiresAt: snap.context.authorizationExpiresAt,
          killRequestId: snap.context.killRequestId,
          killCompleted: snap.context.killCompleted,
          terminalFailure: snap.context.terminalFailure,
          lastError: snap.context.lastError,
          attempts: snap.context.attempts,
        };

        expect(
          actual,
          `${scenario.id} diverged at step #${stepIndex} (${step.event.type})`,
        ).toEqual(step.expected);
      }
    });
  }
});
