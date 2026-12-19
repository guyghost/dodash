import {
  isValidPaperValuationMark,
  projectPaperValuation,
  type PaperValuation,
  type PaperValuationMark,
} from "./paper-valuation.js";
import { normalizePaperPositionProtection, type PaperPositionProtection } from "./paper-position-protection.js";

export const DASHBOARD_PNL_HISTORY_MAX_CYCLES = 50;
export const DASHBOARD_PNL_HISTORY_DEFAULT_LIMIT = 30;
const DASHBOARD_PNL_HISTORY_MIN_LIMIT = 1;

export type DashboardPnlHistoryErrorCode =
  | "INVALID_LIMIT"
  | "INVALID_CYCLE_ROW"
  | "INVALID_ARTIFACTS_JSON"
  | "INVALID_ORDER_ROW"
  | "INVALID_EXECUTION_JSON";

export type DashboardPnlHistoryResult =
  | { readonly ok: true; readonly value: DashboardPnlHistory }
  | {
      readonly ok: false;
      readonly error: { readonly code: DashboardPnlHistoryErrorCode };
    };

/** Ligne de `dodash_cycles` retenue par la fenêtre SQL (models/dashboard-pnl-history.md §2). */
export interface DashboardPnlCycleRow {
  readonly cycleId: string;
  readonly triggeredAt: number;
  readonly completedAt: number | null;
  readonly outcome: string;
  readonly artifactsJson: string;
  readonly productId?: string | null;
}

/** Ligne de `dodash_orders` jointe par `cycle_id` (models/dashboard-pnl-history.md §2). */
export interface DashboardPnlOrderRow {
  readonly productId?: string | null;
  readonly clientOrderId: string;
  readonly cycleId: string;
  readonly status: string;
  readonly executionJson: string | null;
}

export interface DashboardPnlEquityPoint {
  readonly t: number;
  readonly equity: number | null;
  readonly valuation: PaperValuation;
  readonly productId?: string | null;
}

export interface DashboardPnlCycleHistory {
  readonly passiveExecution?: "IMMEDIATE" | "NEXT_PRIMARY_CLOSE";
  /** Heure économique du règlement différé, distincte du réveil et du commit. */
  readonly executedAt?: number;
  readonly cycleId: string;
  readonly triggeredAt: number;
  readonly completedAt: number | null;
  readonly outcome: string;
  readonly marketPrice: number | null;
  readonly valuation: PaperValuation | null;
  readonly side: "BUY" | "SELL" | null;
  readonly quantity: number | null;
  readonly fillPrice: number | null;
  readonly fee: number | null;
  readonly realizedPnl: number | null;
  readonly slippageBps: number | null;
  readonly productId?: string | null;
}

export interface DashboardPnlProtection {
  readonly stopLossPrice: number;
  readonly takeProfitPrice: number;
  readonly protectiveOrderConfirmed: boolean;
}

export interface DashboardPnlHistory {
  /** Points par heure de valorisation : règlement différé, sinon fin ou déclenchement. */
  readonly equityCurve: readonly DashboardPnlEquityPoint[];
  /** Cycles de la fenêtre, plus récent d'abord. */
  readonly cycles: readonly DashboardPnlCycleHistory[];
  readonly openPosition:
    | { readonly quantity: number; readonly averagePrice: number }
    | null;
  readonly protection: DashboardPnlProtection | null;
  readonly openPositionsByProduct?: Readonly<
    Record<string, { readonly quantity: number; readonly averagePrice: number }>
  >;
  readonly protectionsByProduct?: Readonly<
    Record<string, DashboardPnlProtection | null>
  >;
}

interface PortfolioFacts {
  readonly cash: number;
  readonly positionQuantity: number;
  readonly averagePrice: number;
}

interface FillFacts {
  readonly executedAt: unknown;
  readonly price: number;
  readonly quantity: number;
  readonly fee: number;
}

type SubmissionFacts =
  | {
      readonly kind: "trade";
      readonly status: "CONFIRMED" | "PROTECTION_FAILED";
      readonly portfolio: PortfolioFacts;
      readonly fill: FillFacts | null;
      readonly realizedPnl: number | null;
      readonly protectiveOrderConfirmed: boolean;
    }
  | { readonly kind: "portfolio-only"; readonly portfolio: PortfolioFacts }
  | { readonly kind: "none" };

interface ArtifactsFacts {
  readonly passiveExecution: DashboardPnlCycleHistory["passiveExecution"];
  readonly deferredLimit: boolean;
  readonly executedAt: unknown;
  readonly paperProtection: PaperPositionProtection | null;
  readonly productId: string | null;
  readonly marketPrice: number | null;
  readonly hasMarketSnapshot: boolean;
  readonly valuationMark: PaperValuationMark | null;
  readonly side: "BUY" | "SELL" | null;
  readonly quantity: number | null;
  readonly stopLossPrice: number | null;
  readonly takeProfitPrice: number | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isPositiveFinite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;
const isNonNegativeFinite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const isSafeTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isNonEmptyText = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const failure = (code: DashboardPnlHistoryErrorCode): DashboardPnlHistoryResult =>
  Object.freeze({
    ok: false as const,
    error: Object.freeze({ code }),
  });

const parsePortfolio = (value: unknown): PortfolioFacts | null => {
  if (
    !isRecord(value) ||
    !isFiniteNumber(value.cash) ||
    !isFiniteNumber(value.positionQuantity) ||
    !isNonNegativeFinite(value.averagePrice)
  ) {
    return null;
  }
  return {
    cash: value.cash,
    positionQuantity: value.positionQuantity,
    averagePrice: value.averagePrice,
  };
};

const parseFill = (value: unknown): FillFacts | null => {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !isPositiveFinite(value.price) ||
    !isPositiveFinite(value.quantity) ||
    !isNonNegativeFinite(value.fee)
  ) {
    return null;
  }
  return { price: value.price, quantity: value.quantity, fee: value.fee, executedAt: value.executedAt };
};

/**
 * Portefeuille porté : seuls CONFIRMED, PROTECTION_FAILED et
 * NO_SELL_NEEDED font foi (models/dashboard-pnl-history.md §3.2).
 */
const parseSubmission = (raw: string): SubmissionFacts | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const status = parsed.status;
  if (status === "REJECTED" || status === "TERMINAL_FAILED" || status === "UNKNOWN") {
    return { kind: "none" };
  }
  if (
    status !== "CONFIRMED" &&
    status !== "PROTECTION_FAILED" &&
    status !== "NO_SELL_NEEDED"
  ) {
    return null;
  }
  const portfolio = parsePortfolio(parsed.portfolio);
  if (portfolio === null) return null;
  if (status === "NO_SELL_NEEDED") {
    return { kind: "portfolio-only", portfolio };
  }
  const fill = parseFill(parsed.fill);
  if (parsed.fill !== null && fill === null) return null;
  let realizedPnl: number | null = null;
  if ("realizedPnl" in parsed && parsed.realizedPnl !== undefined && parsed.realizedPnl !== null) {
    if (!isFiniteNumber(parsed.realizedPnl)) return null;
    realizedPnl = parsed.realizedPnl;
  }
  const protectiveOrderId = parsed.protectiveOrderId;
  return {
    kind: "trade",
    status,
    portfolio,
    fill,
    realizedPnl,
    protectiveOrderConfirmed:
      typeof protectiveOrderId === "string" && protectiveOrderId.length > 0,
  };
};

/** Champs du cycle extraits d'artifacts_json (models/dashboard-pnl-history.md §2). */
const parseArtifacts = (raw: string): ArtifactsFacts | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  let productId: string | null = null;
  let marketPrice: number | null = null;
  let hasMarketSnapshot = false;
  let valuationMark: PaperValuationMark | null = null;
  if (parsed.market !== undefined) {
    if (!isRecord(parsed.market) || !Array.isArray(parsed.market.candles)) {
      return null;
    }
    if (isNonEmptyText(parsed.market.productId)) {
      productId = parsed.market.productId.trim();
    }
    hasMarketSnapshot = true;
    const last = parsed.market.candles.at(-1);
    if (last !== undefined) {
      if (!isRecord(last) || !isPositiveFinite(last.close)) return null;
      marketPrice = last.close;
    }
    if (isValidPaperValuationMark(parsed.market.valuationMark)) {
      valuationMark = parsed.market.valuationMark;
    }
  }

  let side: "BUY" | "SELL" | null = null;
  let quantity: number | null = null;
  if (parsed.order !== undefined) {
    if (
      !isRecord(parsed.order) ||
      (parsed.order.side !== "BUY" && parsed.order.side !== "SELL") ||
      !isPositiveFinite(parsed.order.quantity)
    ) {
      return null;
    }
    if (isNonEmptyText(parsed.order.productId)) {
      const orderProduct = parsed.order.productId.trim();
      if (productId !== null && orderProduct !== productId) return null;
      productId = orderProduct;
    }
    side = parsed.order.side;
    quantity = parsed.order.quantity;
  }

  let stopLossPrice: number | null = null;
  let takeProfitPrice: number | null = null;
  if (parsed.risk !== undefined) {
    if (!isRecord(parsed.risk)) return null;
    if (parsed.risk.status === "APPROVED") {
      if (
        !isPositiveFinite(parsed.risk.stopLossPrice) ||
        !isPositiveFinite(parsed.risk.takeProfitPrice)
      ) {
        return null;
      }
      stopLossPrice = parsed.risk.stopLossPrice;
      takeProfitPrice = parsed.risk.takeProfitPrice;
    } else if (parsed.risk.status !== "REJECTED") {
      return null;
    }
  }

  const { passiveExecution, execution } = parsed;
  if (passiveExecution !== undefined && passiveExecution !== "IMMEDIATE" && passiveExecution !== "NEXT_PRIMARY_CLOSE") return null;
  if (passiveExecution === "NEXT_PRIMARY_CLOSE" && isRecord(parsed.order) &&
    parsed.order.type !== "MARKET" && parsed.order.type !== "LIMIT") return null;
  const paperProtection = normalizePaperPositionProtection(parsed.paperProtection);
  if (parsed.paperProtection !== undefined && parsed.paperProtection !== null && paperProtection === null) return null;
  return {
    passiveExecution,
    deferredLimit: passiveExecution === "NEXT_PRIMARY_CLOSE" && isRecord(parsed.order) && parsed.order.type === "LIMIT",
    executedAt: isRecord(execution) && isRecord(execution.fill) ? execution.fill.executedAt : undefined,
    paperProtection,
    productId,
    marketPrice,
    hasMarketSnapshot,
    valuationMark,
    side,
    quantity,
    stopLossPrice,
    takeProfitPrice,
  };
};

const parseCycleRow = (
  row: DashboardPnlCycleRow,
): DashboardPnlHistoryErrorCode | null => {
  if (
    !isNonEmptyText(row.cycleId) ||
    !isSafeTime(row.triggeredAt) ||
    !(row.completedAt === null || isSafeTime(row.completedAt)) ||
    !isNonEmptyText(row.outcome) ||
    typeof row.artifactsJson !== "string" ||
    !(
      row.productId === undefined ||
      row.productId === null ||
      isNonEmptyText(row.productId)
    )
  ) {
    return "INVALID_CYCLE_ROW";
  }
  return null;
};

const parseOrderRow = (
  row: DashboardPnlOrderRow,
): DashboardPnlHistoryErrorCode | null => {
  if (
    !isNonEmptyText(row.clientOrderId) ||
    !isNonEmptyText(row.cycleId) ||
    !isNonEmptyText(row.status) ||
    !(row.productId == null || isNonEmptyText(row.productId)) ||
    !(row.executionJson === null || typeof row.executionJson === "string")
  ) {
    return "INVALID_ORDER_ROW";
  }
  return null;
};

const compareCycles = (
  left: DashboardPnlCycleRow,
  right: DashboardPnlCycleRow,
): number =>
  left.triggeredAt - right.triggeredAt ||
  left.cycleId.localeCompare(right.cycleId);

const byClientOrderId = (
  left: DashboardPnlOrderRow,
  right: DashboardPnlOrderRow,
): number => left.clientOrderId.localeCompare(right.clientOrderId);

/**
 * Projection PnL/équité du dashboard : fonction pure, fail-closed.
 * Source normative : models/dashboard-pnl-history.md §3.
 */
export const projectDashboardPnlHistory = (
  cycleRows: readonly DashboardPnlCycleRow[],
  orderRows: readonly DashboardPnlOrderRow[],
  limit: number,
): DashboardPnlHistoryResult => {
  if (
    !Number.isSafeInteger(limit) ||
    limit < DASHBOARD_PNL_HISTORY_MIN_LIMIT ||
    limit > DASHBOARD_PNL_HISTORY_MAX_CYCLES ||
    cycleRows.length > limit
  ) {
    return failure("INVALID_LIMIT");
  }

  const ordersByCycle = new Map<string, DashboardPnlOrderRow[]>();
  for (const row of orderRows) {
    const invalid = parseOrderRow(row);
    if (invalid !== null) return failure(invalid);
    const bucket = ordersByCycle.get(row.cycleId);
    if (bucket === undefined) {
      ordersByCycle.set(row.cycleId, [row]);
    } else {
      bucket.push(row);
    }
  }
  for (const bucket of ordersByCycle.values()) {
    bucket.sort(byClientOrderId);
  }

  const carriedPortfolioByProduct = new Map<string, PortfolioFacts>();
  const carriedMarkByProduct = new Map<string, PaperValuationMark | null>();
  const protectionByProduct = new Map<string, DashboardPnlProtection | null>();
  let lastProductKey = "__single__";
  const equityCurve: DashboardPnlEquityPoint[] = [];
  const cyclesAscending: DashboardPnlCycleHistory[] = [];

  // Le repli sans identité n'est sûr que si toute la fenêtre est mono-produit.
  const products = new Set<string>();
  const entries = [];
  for (const cycleRow of cycleRows) {
    const invalidCycle = parseCycleRow(cycleRow);
    if (invalidCycle !== null) return failure(invalidCycle);
    const artifacts = parseArtifacts(cycleRow.artifactsJson);
    if (artifacts === null) return failure("INVALID_ARTIFACTS_JSON");
    let explicitProductId = cycleRow.productId?.trim() ?? artifacts.productId;
    if (artifacts.productId !== null && artifacts.productId !== explicitProductId) {
      return failure("INVALID_ARTIFACTS_JSON");
    }
    const orders = ordersByCycle.get(cycleRow.cycleId) ?? [];
    for (const order of orders) {
      if (order.productId == null) continue;
      const orderProduct = order.productId.trim();
      if (explicitProductId !== null && orderProduct !== explicitProductId) {
        return failure("INVALID_ORDER_ROW");
      }
      explicitProductId = orderProduct;
    }
    if (explicitProductId !== null) products.add(explicitProductId);
    const noFill = cycleRow.outcome === "ORDER_PENDING" || cycleRow.outcome === "ORDER_EXPIRED" ||
      (cycleRow.outcome === "CANCELLED" && artifacts.passiveExecution === "NEXT_PRIMARY_CLOSE");
    if (cycleRow.outcome === "ORDER_PENDING" && cycleRow.completedAt !== null) return failure("INVALID_CYCLE_ROW");
    let executedAt: number | undefined;
    if (artifacts.deferredLimit && cycleRow.outcome === "ORDER_CONFIRMED") {
      if (!isSafeTime(artifacts.executedAt) || artifacts.executedAt <= cycleRow.triggeredAt ||
        cycleRow.completedAt === null || artifacts.executedAt > cycleRow.completedAt) {
        return failure("INVALID_ARTIFACTS_JSON");
      }
      executedAt = artifacts.executedAt;
    }
    entries.push({ cycleRow, artifacts, explicitProductId, orders, noFill, executedAt });
  }

  // À T+D le règlement précède la nouvelle décision, même si le commit est tardif.
  entries.sort((a, b) =>
    (a.executedAt ?? a.cycleRow.triggeredAt) - (b.executedAt ?? b.cycleRow.triggeredAt) ||
    compareCycles(a.cycleRow, b.cycleRow));
  for (const { cycleRow, artifacts, explicitProductId, orders, noFill, executedAt } of entries) {
    const productKey = explicitProductId ?? (products.size > 1 ? "__single__" : lastProductKey);
    if (explicitProductId !== null) {
      lastProductKey = explicitProductId;
    }
    if (artifacts.hasMarketSnapshot) {
      carriedMarkByProduct.set(productKey, artifacts.valuationMark);
    }

    const previousPortfolio = carriedPortfolioByProduct.get(productKey) ?? null;
    let trade:
      | {
          readonly side: "BUY" | "SELL";
          readonly quantity: number;
          readonly fillPrice: number;
          readonly fee: number;
          readonly persistedRealizedPnl: number | null;
        }
      | null = null;

    for (const orderRow of orders) {
      if (orderRow.executionJson === null) continue;
      const submission = parseSubmission(orderRow.executionJson);
      if (submission === null) return failure("INVALID_EXECUTION_JSON");
      if (submission.kind === "none") continue;
      if (noFill || (executedAt !== undefined && (
        submission.kind !== "trade" || submission.status !== "CONFIRMED" ||
        submission.fill?.executedAt !== executedAt || trade !== null
      ))) return failure("INVALID_EXECUTION_JSON");
      if (explicitProductId === null && products.size > 1) return failure("INVALID_ORDER_ROW");
      const status = submission.kind === "trade" ? submission.status : "NO_SELL_NEEDED";
      if (orderRow.status !== status) return failure("INVALID_EXECUTION_JSON");
      // §3.2 : chaque soumission porteuse met à jour le portefeuille porté du produit.
      carriedPortfolioByProduct.set(productKey, submission.portfolio);
      // §3.2 : le premier ordre porteur d'un fill confirme le trade du
      // cycle. Un PROTECTION_FAILED portant un fill est structurellement
      // une sortie de vente (§3.3), même sans intention persistée.
      if (
        trade === null &&
        submission.kind === "trade" &&
        submission.fill !== null
      ) {
        const side =
          artifacts.side ??
          (submission.status === "PROTECTION_FAILED" ? "SELL" : null);
        if (side !== null) {
          trade = {
            side,
            quantity: submission.fill.quantity,
            fillPrice: submission.fill.price,
            fee: submission.fill.fee,
            persistedRealizedPnl: submission.realizedPnl,
          };
        }
      }
      if (
        submission.kind === "trade" &&
        ((artifacts.side === "BUY" && submission.portfolio.positionQuantity > 0) ||
          (artifacts.side === "SELL" && submission.portfolio.positionQuantity < 0))
      ) {
        protectionByProduct.set(productKey, artifacts.stopLossPrice === null || artifacts.takeProfitPrice === null ? null : {
          stopLossPrice: artifacts.stopLossPrice,
          takeProfitPrice: artifacts.takeProfitPrice,
          protectiveOrderConfirmed: submission.protectiveOrderConfirmed,
        });
      }
      if (submission.portfolio.positionQuantity === 0) protectionByProduct.delete(productKey);
    }

    if (executedAt !== undefined && trade === null) return failure("INVALID_EXECUTION_JSON");
    const protectedPortfolio = carriedPortfolioByProduct.get(productKey);
    if (!noFill && artifacts.paperProtection !== null && protectedPortfolio !== undefined &&
      artifacts.paperProtection.averagePrice === protectedPortfolio.averagePrice &&
      ((artifacts.paperProtection.side === "LONG" && protectedPortfolio.positionQuantity > 0) ||
        (artifacts.paperProtection.side === "SHORT" && protectedPortfolio.positionQuantity < 0))) {
      protectionByProduct.set(productKey, {
        stopLossPrice: artifacts.paperProtection.stopLossPrice,
        takeProfitPrice: artifacts.paperProtection.takeProfitPrice,
        protectiveOrderConfirmed: false,
      });
    }

    let realizedPnl: number | null = null;
    let slippageBps: number | null = null;
    if (trade !== null) {
      if (trade.persistedRealizedPnl !== null) {
        realizedPnl = trade.persistedRealizedPnl;
      } else if (
        previousPortfolio !== null &&
        trade.side === "SELL" &&
        previousPortfolio.positionQuantity > 0
      ) {
        const closedQuantity = Math.min(
          previousPortfolio.positionQuantity,
          trade.quantity,
        );
        realizedPnl =
          (trade.fillPrice - previousPortfolio.averagePrice) * closedQuantity -
          trade.fee;
      } else if (
        previousPortfolio !== null &&
        trade.side === "BUY" &&
        previousPortfolio.positionQuantity < 0
      ) {
        const closedQuantity = Math.min(
          Math.abs(previousPortfolio.positionQuantity),
          trade.quantity,
        );
        realizedPnl =
          (previousPortfolio.averagePrice - trade.fillPrice) * closedQuantity -
          trade.fee;
      }
      if (artifacts.valuationMark !== null) {
        const direction = trade.side === "SELL" ? -1 : 1;
        slippageBps =
          ((trade.fillPrice - artifacts.valuationMark.price) / artifacts.valuationMark.price) *
          10_000 *
          direction;
      }
    }

    const carriedPortfolio = carriedPortfolioByProduct.get(productKey) ?? null;
    const carriedMark = carriedMarkByProduct.get(productKey) ?? null;
    let valuation: PaperValuation | null = null;
    if (carriedPortfolio !== null) {
      const asOf = executedAt ?? cycleRow.completedAt ?? cycleRow.triggeredAt;
      const projected = projectPaperValuation({
        cash: carriedPortfolio.cash,
        positionQuantity: carriedPortfolio.positionQuantity,
        mark: carriedMark,
        asOf,
      });
      if (!projected.ok) return failure("INVALID_ARTIFACTS_JSON");
      valuation = projected.value;
      equityCurve.push({
        t: asOf,
        equity: valuation.equity,
        valuation,
        ...(explicitProductId !== null ? { productId: explicitProductId } : {}),
      });
    }

    cyclesAscending.push({
      cycleId: cycleRow.cycleId,
      ...(artifacts.passiveExecution === undefined ? {} : { passiveExecution: artifacts.passiveExecution }),
      ...(executedAt === undefined ? {} : { executedAt }),
      triggeredAt: cycleRow.triggeredAt,
      completedAt: cycleRow.completedAt,
      outcome: cycleRow.outcome,
      marketPrice: artifacts.marketPrice,
      valuation,
      side: trade?.side ?? null,
      quantity: trade?.quantity ?? null,
      fillPrice: trade?.fillPrice ?? null,
      fee: trade?.fee ?? null,
      realizedPnl,
      slippageBps,
      ...(explicitProductId !== null ? { productId: explicitProductId } : {}),
    });
  }

  const finalPortfolio = carriedPortfolioByProduct.get(lastProductKey) ?? null;
  const finalProtection = protectionByProduct.get(lastProductKey) ?? null;
  const openPosition =
    finalPortfolio !== null && finalPortfolio.positionQuantity !== 0
      ? {
          quantity: finalPortfolio.positionQuantity,
          averagePrice: finalPortfolio.averagePrice,
        }
      : null;

  const openPositionsByProduct: Record<
    string,
    { readonly quantity: number; readonly averagePrice: number }
  > = {};
  const protectionsByProduct: Record<string, DashboardPnlProtection | null> = {};
  let hasExplicitProductPositions = false;
  for (const [key, pf] of carriedPortfolioByProduct.entries()) {
    if (key === "__single__" || pf.positionQuantity === 0) continue;
    hasExplicitProductPositions = true;
    openPositionsByProduct[key] = Object.freeze({
      quantity: pf.positionQuantity,
      averagePrice: pf.averagePrice,
    });
    const prot = protectionByProduct.get(key) ?? null;
    protectionsByProduct[key] = prot === null ? null : Object.freeze(prot);
  }

  return Object.freeze({
    ok: true as const,
    value: Object.freeze({
      equityCurve: Object.freeze(equityCurve.sort((left, right) => left.t - right.t)),
      cycles: Object.freeze(cyclesAscending.reverse()),
      openPosition: openPosition === null ? null : Object.freeze(openPosition),
      protection:
        openPosition === null ? null : finalProtection,
      ...(hasExplicitProductPositions
        ? {
            openPositionsByProduct: Object.freeze(openPositionsByProduct),
            protectionsByProduct: Object.freeze(protectionsByProduct),
          }
        : {}),
    }),
  });
};
