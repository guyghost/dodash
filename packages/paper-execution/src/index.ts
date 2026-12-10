import {
  createFill,
  err,
  ok,
  type Fill,
  type OrderIntent,
  type Result,
} from "@dodash/domain";

export interface PaperBrokerConfig {
  readonly feeBps: number;
  readonly slippageBps: number;
  readonly makerFeeBps?: number;
  readonly allowShort?: boolean;
}

export interface PaperPortfolio {
  readonly cash: number;
  readonly positionQuantity: number;
  readonly averagePrice: number;
}

export interface PaperTrade {
  readonly fill: Fill;
  readonly closedQuantity: number;
  readonly realizedPnl: number;
}

export interface PaperExecution {
  readonly portfolio: PaperPortfolio;
  readonly trade: PaperTrade;
}

export type PaperBrokerError =
  | { readonly code: "INVALID_BROKER_CONFIG" }
  | { readonly code: "INVALID_MARKET_PRICE" }
  | { readonly code: "INVALID_FILL_RESULT" }
  | { readonly code: "INSUFFICIENT_CASH" }
  | { readonly code: "INSUFFICIENT_POSITION" };

const validBps = (value: number): boolean =>
  Number.isFinite(value) && value >= 0 && value < 10_000;

const validConfig = (config: PaperBrokerConfig): boolean =>
  validBps(config.feeBps) &&
  validBps(config.slippageBps) &&
  (config.makerFeeBps === undefined || validBps(config.makerFeeBps));

export const executePaperOrder = (
  portfolio: PaperPortfolio,
  intent: OrderIntent,
  marketPrice: number,
  executedAt: number,
  config: PaperBrokerConfig,
): Result<PaperExecution, PaperBrokerError> => {
  if (!validConfig(config)) return err({ code: "INVALID_BROKER_CONFIG" });
  if (!Number.isFinite(marketPrice) || marketPrice <= 0) {
    return err({ code: "INVALID_MARKET_PRICE" });
  }

  const isPassiveLimit = intent.type === "LIMIT";
  if (
    isPassiveLimit &&
    (intent.limitPrice === null || !Number.isFinite(intent.limitPrice) || intent.limitPrice <= 0)
  ) {
    return err({ code: "INVALID_MARKET_PRICE" });
  }
  const direction = intent.side === "BUY" ? 1 : -1;
  const price =
    isPassiveLimit && intent.limitPrice !== null
      ? intent.limitPrice
      : marketPrice * (1 + direction * (config.slippageBps / 10_000));
  const appliedFeeBps = isPassiveLimit ? (config.makerFeeBps ?? config.feeBps) : config.feeBps;
  const fee = price * intent.quantity * (appliedFeeBps / 10_000);
  const notional = price * intent.quantity;
  const cashTolerance = Math.max(1, Math.abs(portfolio.cash)) * Number.EPSILON * 16;
  const positionTolerance =
    Math.max(1, Math.abs(portfolio.positionQuantity)) * Number.EPSILON * 16;
  if (intent.side === "BUY") {
    if (config.allowShort === true) {
      const openingLongQty = Math.max(
        0,
        intent.quantity - Math.max(0, -portfolio.positionQuantity),
      );
      if (
        openingLongQty > positionTolerance &&
        openingLongQty * price + fee > portfolio.cash + cashTolerance
      ) {
        return err({ code: "INSUFFICIENT_CASH" });
      }
    } else if (notional + fee > portfolio.cash + cashTolerance) {
      return err({ code: "INSUFFICIENT_CASH" });
    }
  }
  if (intent.side === "SELL") {
    if (config.allowShort === true) {
      const openingShortQty = Math.max(0, intent.quantity - Math.max(0, portfolio.positionQuantity));
      const freeCashForShort =
        portfolio.positionQuantity < 0
          ? portfolio.cash - 2 * Math.abs(portfolio.positionQuantity) * price
          : portfolio.cash;
      if (
        openingShortQty > positionTolerance &&
        openingShortQty * price + fee > freeCashForShort + cashTolerance
      ) {
        return err({ code: "INSUFFICIENT_CASH" });
      }
    } else if (intent.quantity > portfolio.positionQuantity + positionTolerance) {
      return err({ code: "INSUFFICIENT_POSITION" });
    }
  }
  const fill = createFill({
    fillId: `paper:${intent.clientOrderId}:${executedAt}`,
    clientOrderId: intent.clientOrderId,
    exchangeOrderId: `paper:${intent.clientOrderId}`,
    price,
    quantity: intent.quantity,
    fee,
    executedAt,
  });
  if (!fill.ok) return err({ code: "INVALID_FILL_RESULT" });

  const current = portfolio.positionQuantity;
  const delta = direction * intent.quantity;
  const sameDirection = current === 0 || Math.sign(current) === Math.sign(delta);
  const closedQuantity = sameDirection
    ? 0
    : Math.min(Math.abs(current), Math.abs(delta));
  const rawNextQuantity = current + delta;
  const nextQuantity =
    Math.abs(rawNextQuantity) <= positionTolerance ? 0 : rawNextQuantity;
  const isFlip =
    closedQuantity > 0 &&
    nextQuantity !== 0 &&
    Math.sign(nextQuantity) !== Math.sign(current);
  const closeFee = isFlip ? fee * (closedQuantity / intent.quantity) : fee;
  const openFee = isFlip ? fee - closeFee : 0;
  const grossRealized =
    closedQuantity === 0
      ? 0
      : current > 0
        ? (price - portfolio.averagePrice) * closedQuantity
        : (portfolio.averagePrice - price) * closedQuantity;
  const realizedPnl = closedQuantity === 0 ? 0 : grossRealized - closeFee;

  let averagePrice = portfolio.averagePrice;
  if (sameDirection) {
    averagePrice =
      nextQuantity === 0
        ? 0
        : (Math.abs(current) * portfolio.averagePrice +
            Math.abs(delta) * price +
            (intent.side === "BUY" ? fee : -fee)) /
          Math.abs(nextQuantity);
  } else if (nextQuantity === 0) {
    averagePrice = 0;
  } else if (isFlip) {
    averagePrice =
      (Math.abs(nextQuantity) * price +
        (intent.side === "BUY" ? openFee : -openFee)) /
      Math.abs(nextQuantity);
  }

  const cashDelta = intent.side === "BUY" ? -(notional + fee) : notional - fee;
  const rawCash = portfolio.cash + cashDelta;
  let cash: number;
  if (Math.abs(rawCash) <= cashTolerance) {
    // Clear floating-point dust around zero.
    cash = 0;
  } else if (rawCash < -cashTolerance) {
    // Liquidation floor: PaperPortfolio enforces the non-negative cash invariant
    // (cash >= 0, required by models/paper-valuation.ts) when a short close loss
    // exceeds available cash. The full negative realizedPnl is still recorded on the trade.
    cash = 0;
  } else {
    cash = rawCash;
  }
  return ok(
    Object.freeze({
      portfolio: Object.freeze({
        cash,
        positionQuantity: nextQuantity,
        averagePrice,
      }),
      trade: Object.freeze({ fill: fill.value, closedQuantity, realizedPnl }),
    }),
  );
};
