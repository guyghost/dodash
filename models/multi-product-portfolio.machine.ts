import { assign, setup } from "xstate";

/**
 * Modèle normatif du portefeuille multi-produits (models/
 * multi-product-portfolio.md §5). L'orchestrateur du Durable Object :
 * un acteur `tradingCycleMachine` par produit, des rapports d'exposition
 * par effet, et l'admission consolidée des propositions de risque
 * (INV-P1, INV-P2, INV-P3, INV-P4, INV-P5). La machine ne voit ni prix
 * ni ordre — uniquement des notionals d'exposition rapportés.
 */

export interface PortfolioRiskLimits {
  readonly maxGrossExposure: number;
  readonly maxDailyLoss: number;
}

export type PortfolioProductStatus =
  | "running"
  | "stopped"
  | "halted"
  | "failed";

export type PortfolioConsolidatedReasonCode =
  | "CONSOLIDATED_DAILY_LOSS_LIMIT"
  | "CONSOLIDATED_GROSS_EXPOSURE_LIMIT"
  | "CONSOLIDATED_KILL_SWITCH"
  | "PASSIVE_ORDER_PENDING"
  | "INVALID_PASSIVE_RESERVATIONS"
  | "UNKNOWN_PRODUCT";

export interface PortfolioRiskDecisionRecord {
  readonly productId: string;
  readonly approved: boolean;
  readonly reasonCode: PortfolioConsolidatedReasonCode | null;
}

export type PortfolioWorkflowErrorCode =
  | "CONTROL_PERMISSION_REQUIRED"
  | "INVALID_PORTFOLIO_INPUT"
  | "UNKNOWN_PRODUCT";

export interface PortfolioWorkflowError {
  readonly code: PortfolioWorkflowErrorCode;
}

export interface MultiProductPortfolioInput {
  readonly products: readonly string[];
  readonly limits: PortfolioRiskLimits;
}

export interface MultiProductPortfolioContext {
  readonly products: readonly string[];
  readonly statuses: Readonly<Record<string, PortfolioProductStatus>>;
  readonly exposure: Readonly<Record<string, number>>;
  readonly dailyPnl: Readonly<Record<string, number>>;
  readonly limits: PortfolioRiskLimits;
  readonly killSwitchActive: boolean;
  readonly lastDecision: PortfolioRiskDecisionRecord | null;
  readonly lastError: PortfolioWorkflowError | null;
}

export type MultiProductPortfolioEvent =
  | { type: "PORTFOLIO_STARTED" }
  | { type: "PRODUCT_STOPPED"; productId: string }
  | { type: "PRODUCT_HALTED"; productId: string }
  | { type: "PRODUCT_FAILED"; productId: string }
  | {
      type: "PRODUCT_EXPOSURE_REPORTED";
      productId: string;
      grossExposure: number;
      dailyPnl: number;
    }
  | {
      type: "RISK_PROPOSED";
      productId: string;
      proposedGrossExposure: number;
      positionChange?: { readonly currentQuantity: number; readonly projectedQuantity: number };
      /** Projection éphémère du journal. Null signale une lecture incertaine. */
      passiveFloors?: Readonly<Record<string, number>> | null;
    }
  | { type: "KILL_SWITCH_ENGAGED"; controlId: string }
  | { type: "RESET" };

// INV-P4 : les sommes consolidées itèrent des clés triées — l'addition
// en virgule flottante n'est pas associative, l'ordre fixe garantit le
// déterminisme du rejeu.
const sortedKeys = (
  record: Readonly<Record<string, number>>,
): readonly string[] => Object.keys(record).sort();

const sumOverSorted = (record: Readonly<Record<string, number>>): number =>
  sortedKeys(record).reduce((total, key) => total + (record[key] ?? 0), 0);

type RiskProposal = Extract<MultiProductPortfolioEvent, { type: "RISK_PROPOSED" }>;

// INV-P1. Les créneaux sont triés à la création. Une intention en attente
// impose un plancher, sans additionner deux fois la position déjà détenue.
const proposedExposure = (
  context: MultiProductPortfolioContext,
  event: RiskProposal,
): number | null => {
  const { passiveFloors: floors } = event;
  if (floors !== undefined) {
    if (floors === null || typeof floors !== "object" || Array.isArray(floors)) return null;
    for (const [id, floor] of Object.entries(floors)) {
      if (!Object.hasOwn(context.statuses, id) || !Number.isFinite(floor) || floor < 0) return null;
    }
  }
  let total = 0;
  for (const id of context.products) {
    const gross = id === event.productId ? event.proposedGrossExposure : context.exposure[id];
    if (gross === undefined || !Number.isFinite(gross) || gross < 0) return null;
    const floor = floors !== undefined && Object.hasOwn(floors, id) ? floors[id]! : 0;
    total += Math.max(gross, floor);
  }
  return Number.isFinite(total) ? total : null;
};

const admissionFailure = (
  context: MultiProductPortfolioContext,
  event: RiskProposal,
): PortfolioConsolidatedReasonCode | null => {
  const { productId, proposedGrossExposure, positionChange: change, passiveFloors } = event;
  if (!Object.hasOwn(context.statuses, productId)) return "UNKNOWN_PRODUCT";
  if (context.killSwitchActive) return "CONSOLIDATED_KILL_SWITCH";
  if (
    context.statuses[productId] !== "running" ||
    !Number.isFinite(proposedGrossExposure) ||
    proposedGrossExposure < 0
  ) {
    return "CONSOLIDATED_GROSS_EXPOSURE_LIMIT";
  }
  const total = proposedExposure(context, event);
  if (total === null) return "INVALID_PASSIVE_RESERVATIONS";
  if (passiveFloors && Object.hasOwn(passiveFloors, productId)) return "PASSIVE_ORDER_PENDING";
  const projected = change === undefined || !Number.isFinite(change.projectedQuantity)
    ? Number.NaN
    : Math.abs(change.projectedQuantity) <= 1e-12 ? 0 : change.projectedQuantity;
  const reducing = change === undefined
    ? proposedGrossExposure < (context.exposure[productId] ?? 0)
    : Number.isFinite(change.currentQuantity) &&
      Math.abs(projected) < Math.abs(change.currentQuantity) &&
      (projected === 0 || Math.sign(projected) === Math.sign(change.currentQuantity));
  if (reducing) return null;
  const dailyPnl = sumOverSorted(context.dailyPnl);
  if (!Number.isFinite(dailyPnl) || dailyPnl <= -context.limits.maxDailyLoss) {
    return "CONSOLIDATED_DAILY_LOSS_LIMIT";
  }
  return total <= context.limits.maxGrossExposure ? null : "CONSOLIDATED_GROSS_EXPOSURE_LIMIT";
};

const validLimits = (limits: PortfolioRiskLimits): boolean =>
  Number.isFinite(limits.maxGrossExposure) &&
  limits.maxGrossExposure > 0 &&
  Number.isFinite(limits.maxDailyLoss) &&
  limits.maxDailyLoss > 0;

const zeroed = (
  products: readonly string[],
): Readonly<Record<string, number>> =>
  Object.freeze(Object.fromEntries(products.map((product) => [product, 0])));

const runningStatuses = (
  products: readonly string[],
): Readonly<Record<string, PortfolioProductStatus>> =>
  Object.freeze(
    Object.fromEntries(products.map((product) => [product, "running"] as const)),
  );

const productOf = (
  event: MultiProductPortfolioEvent,
): string | null =>
  "productId" in event && typeof event.productId === "string"
    ? event.productId
    : null;

export const multiProductPortfolioMachine = setup({
  types: {
    context: {} as MultiProductPortfolioContext,
    events: {} as MultiProductPortfolioEvent,
    input: {} as MultiProductPortfolioInput,
  },
  guards: {
    // Entrée invalide (doublon, liste vide, limites non positives) :
    // fail-closed, la machine n'est jamais opérable (INV-P5).
    inputValid: ({ context }) =>
      context.products.length > 0 &&
      new Set(context.products).size === context.products.length &&
      validLimits(context.limits),
    productKnown: ({ context, event }) => {
      const productId = productOf(event);
      return productId !== null && Object.hasOwn(context.statuses, productId);
    },
    controlIdPresent: ({ event }) =>
      event.type === "KILL_SWITCH_ENGAGED" && event.controlId.trim().length > 0,
    // INV-P1 à INV-P3. La garde et le motif de rejet utilisent le même calcul.
    admissible: ({ context, event }) =>
      event.type === "RISK_PROPOSED" && admissionFailure(context, event) === null,
    // INV-P3 : quiescence — aucun produit pending/running restant.
    portfolioQuiescent: ({ context }) =>
      context.products.every(
        (product) =>
          context.statuses[product] !== "running" &&
          context.statuses[product] !== undefined,
      ),
  },
  actions: {
    initializePortfolio: assign(({ context }) => ({
      statuses: runningStatuses(context.products),
      exposure: zeroed(context.products),
      dailyPnl: zeroed(context.products),
      killSwitchActive: false,
      lastDecision: null,
      lastError: null,
    })),
    markProductStopped: assign(({ context, event }) => {
      const productId = productOf(event);
      if (productId === null) return {};
      return {
        statuses: { ...context.statuses, [productId]: "stopped" },
      };
    }),
    markProductHalted: assign(({ context, event }) => {
      const productId = productOf(event);
      if (productId === null) return {};
      return {
        statuses: { ...context.statuses, [productId]: "halted" },
      };
    }),
    markProductFailed: assign(({ context, event }) => {
      const productId = productOf(event);
      if (productId === null) return {};
      return {
        statuses: { ...context.statuses, [productId]: "failed" },
      };
    }),
    recordExposure: assign(({ context, event }) => {
      if (event.type !== "PRODUCT_EXPOSURE_REPORTED") return {};
      return {
        exposure: { ...context.exposure, [event.productId]: event.grossExposure },
        dailyPnl: { ...context.dailyPnl, [event.productId]: event.dailyPnl },
      };
    }),
    // INV-P5 : la décision consolidée est une garde de cette machine ;
    // l'interpréteur lit `lastDecision` après `send` et n'agit que sur
    // `approved`.
    commitProposal: assign(({ context, event }) => {
      if (event.type !== "RISK_PROPOSED") return {};
      return {
        exposure: {
          ...context.exposure,
          [event.productId]: event.proposedGrossExposure,
        },
        lastDecision: {
          productId: event.productId,
          approved: true,
          reasonCode: null,
        },
      };
    }),
    rejectProposal: assign(({ context, event }) => {
      if (event.type !== "RISK_PROPOSED") return {};
      const reasonCode = admissionFailure(context, event);
      return {
        lastDecision: {
          productId: event.productId,
          approved: false,
          reasonCode,
        },
      };
    }),
    requestKillSwitch: assign({ killSwitchActive: true }),
    recordControlDenied: assign({
      lastError: { code: "CONTROL_PERMISSION_REQUIRED" },
    }),
    recordUnknownProduct: assign({
      lastError: { code: "UNKNOWN_PRODUCT" },
    }),
    resetPortfolio: assign(({ context }) => ({
      products: context.products,
      statuses: {},
      exposure: {},
      dailyPnl: {},
      killSwitchActive: false,
      lastDecision: null,
      lastError: null,
    })),
  },
}).createMachine({
  id: "multiProductPortfolio",
  context: ({ input }) => ({
    products: Object.freeze([...input.products].sort()),
    statuses: {},
    exposure: {},
    dailyPnl: {},
    limits: input.limits,
    killSwitchActive: false,
    lastDecision: null,
    lastError: null,
  }),
  initial: "validating",
  states: {
    validating: {
      always: [
        { guard: "inputValid", target: "idle" },
        { target: "rejected" },
      ],
    },
    rejected: {},
    idle: {
      on: {
        PORTFOLIO_STARTED: {
          target: "running",
          actions: "initializePortfolio",
        },
      },
    },
    running: {
      always: { guard: "portfolioQuiescent", target: "complete" },
      on: {
        RISK_PROPOSED: [
          { guard: "admissible", actions: "commitProposal" },
          { actions: "rejectProposal" },
        ],
        PRODUCT_STOPPED: [
          { guard: "productKnown", actions: "markProductStopped" },
          { actions: "recordUnknownProduct" },
        ],
        PRODUCT_HALTED: [
          { guard: "productKnown", actions: "markProductHalted" },
          { actions: "recordUnknownProduct" },
        ],
        PRODUCT_FAILED: [
          { guard: "productKnown", actions: "markProductFailed" },
          { actions: "recordUnknownProduct" },
        ],
        PRODUCT_EXPOSURE_REPORTED: [
          { guard: "productKnown", actions: "recordExposure" },
          { actions: "recordUnknownProduct" },
        ],
        KILL_SWITCH_ENGAGED: [
          {
            guard: "controlIdPresent",
            target: "draining",
            actions: "requestKillSwitch",
          },
          { actions: "recordControlDenied" },
        ],
      },
    },
    draining: {
      always: { guard: "portfolioQuiescent", target: "halted" },
      on: {
        RISK_PROPOSED: { actions: "rejectProposal" },
        PRODUCT_STOPPED: [
          { guard: "productKnown", actions: "markProductStopped" },
          { actions: "recordUnknownProduct" },
        ],
        PRODUCT_HALTED: [
          { guard: "productKnown", actions: "markProductHalted" },
          { actions: "recordUnknownProduct" },
        ],
        PRODUCT_FAILED: [
          { guard: "productKnown", actions: "markProductFailed" },
          { actions: "recordUnknownProduct" },
        ],
        PRODUCT_EXPOSURE_REPORTED: [
          { guard: "productKnown", actions: "recordExposure" },
          { actions: "recordUnknownProduct" },
        ],
        KILL_SWITCH_ENGAGED: [
          { guard: "controlIdPresent", actions: "requestKillSwitch" },
          { actions: "recordControlDenied" },
        ],
      },
    },
    complete: {
      on: { RESET: { target: "idle", actions: "resetPortfolio" } },
    },
    halted: {
      on: { RESET: { target: "idle", actions: "resetPortfolio" } },
    },
  },
});
