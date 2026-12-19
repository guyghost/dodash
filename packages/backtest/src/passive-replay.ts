import { err, ok, type Candle, type OrderIntent, type Result } from "@dodash/domain";
import {
  paperPassiveOrderMachine,
  type PaperPositionProtection,
  type PassiveResolution,
} from "@dodash/models";
import { initialTransition, transition, type SnapshotFrom } from "xstate";

import {
  executePaperOrder,
  type PaperBrokerConfig,
  type PaperBrokerError,
  type PaperExecution,
  type PaperPortfolio,
} from "./paper-broker.js";

export interface PassiveReplayEntry {
  readonly clientOrderId: string;
  readonly decisionClose: number;
  readonly outcome: "FILLED" | "EXPIRED" | "CANCELLED" | "PENDING";
}

export type PassiveReplayFailure = {
  readonly code: "PASSIVE_ORDER_FAILURE";
  readonly cause: "INVALID_INTENT" | "INVALID_OBSERVATION" | "INVALID_FILL_PROOF" | "INVALID_PRIOR_STOP" | "INVALID_BREAK_EVEN";
};

export interface PendingPassiveOrder {
  readonly intent: OrderIntent;
  readonly snapshot: SnapshotFrom<typeof paperPassiveOrderMachine>;
}

export const acceptPassiveOrder = (
  intent: OrderIntent,
  decisionClose: number,
  intervalMs: number,
  protection: PaperPositionProtection | null,
): Result<PendingPassiveOrder, PassiveReplayFailure> => {
  if (intent.type !== "LIMIT" || intent.limitPrice === null) {
    return err({ code: "PASSIVE_ORDER_FAILURE", cause: "INVALID_INTENT" });
  }
  const [snapshot] = initialTransition(paperPassiveOrderMachine, {
    clientOrderId: intent.clientOrderId,
    productId: intent.productId,
    side: intent.side,
    quantity: intent.quantity,
    limitPrice: intent.limitPrice,
    decisionClose,
    intervalMs,
    priorStop: protection === null
      ? null
      : { side: protection.side, stopLossPrice: protection.stopLossPrice },
  });
  return snapshot.matches("pending")
    ? ok({ intent, snapshot })
    : err({ code: "PASSIVE_ORDER_FAILURE", cause: "INVALID_INTENT" });
};

export const passiveEntry = (
  pending: PendingPassiveOrder,
  outcome: PassiveReplayEntry["outcome"],
): PassiveReplayEntry => {
  const { clientOrderId, decisionClose } = pending.snapshot.context.order;
  return Object.freeze({ clientOrderId, decisionClose, outcome });
};

// The replay owns one snapshot per accepted intent. The broker result stays
// local until the machine has checked the fill against that exact intent.
export const settlePassiveOrder = (
  pending: PendingPassiveOrder,
  candle: Candle,
  productId: string,
  intervalMs: number,
  portfolio: PaperPortfolio,
  broker: PaperBrokerConfig,
): Result<
  { readonly resolution: PassiveResolution; readonly entry: PassiveReplayEntry; readonly execution: PaperExecution | null },
  PassiveReplayFailure | { readonly code: "BROKER_FAILURE"; readonly cause: PaperBrokerError }
> => {
  const [observed] = transition(paperPassiveOrderMachine, pending.snapshot, {
    type: "CANDLE_OBSERVED",
    observedAt: candle.start + intervalMs,
    observation: { kind: "UNIQUE", candle: { ...candle, productId, intervalMs } },
  });
  const { resolution } = observed.context;
  if (observed.matches("expired") || observed.matches("cancelled")) {
    const outcome = observed.matches("expired") ? "EXPIRED" : "CANCELLED";
    if (resolution?.kind !== (outcome === "EXPIRED" ? "EXPIRE" : "CANCEL")) {
      return err({ code: "PASSIVE_ORDER_FAILURE", cause: "INVALID_OBSERVATION" });
    }
    return ok({ resolution, entry: passiveEntry(pending, outcome), execution: null });
  }
  if (!observed.matches("settling") || resolution?.kind !== "FILL") {
    return err({ code: "PASSIVE_ORDER_FAILURE", cause: "INVALID_OBSERVATION" });
  }
  const result = executePaperOrder(
    portfolio, pending.intent, resolution.price, resolution.effectiveAt, broker,
  );
  const [terminal] = transition(paperPassiveOrderMachine, observed, result.ok
    ? { type: "FILL_CONFIRMED", fill: result.value.trade.fill }
    : { type: "FILL_REJECTED" });
  if (!result.ok) return err({ code: "BROKER_FAILURE", cause: result.error });
  return terminal.matches("filled")
    ? ok({ resolution, entry: passiveEntry(pending, "FILLED"), execution: result.value })
    : err({ code: "PASSIVE_ORDER_FAILURE", cause: "INVALID_FILL_PROOF" });
};
