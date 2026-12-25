import { ABC_PROTOCOL } from "./paper-abc-holdout.js";
import type {
	StopDepthBook,
	StopDepthFill,
	StopDepthPocket,
} from "./paper-stop-depth-settlement.types.js";
import { STOP_SETTLEMENT_HASH } from "./paper-stop-settlement.js";
export const T = 1798028100000,
	eth = "ETH-USD",
	xrp = "XRP-USD",
	slot = T + 295000;
const header = {
	version: 1,
	arm: "C",
	configHash: ABC_PROTOCOL.arms.C.configHash,
	revision: 15,
	closeAt: T,
};
const trialId = "depth",
	hash = STOP_SETTLEMENT_HASH[15];
export function book(
	revision = 15,
	prior?: Readonly<Record<string, StopDepthPocket>>,
): StopDepthBook {
	const closeAt = T + (revision - 15) * 300000,
		pockets: Record<string, StopDepthPocket> = {},
		equity: Record<string, number> = {},
		exposure: Record<string, number> = {};
	for (const productId of ABC_PROTOCOL.products) {
		const q = productId === eth ? 2 : productId === xrp ? 3 : 0;
		const portfolio = prior?.[productId]?.portfolio ?? {
			cash: 10000 - q * 101,
			averagePrice: q ? 101 : 0,
			positionQuantity: q,
		};
		const price = 100 + revision - 15;
		exposure[productId] = price * portfolio.positionQuantity;
		equity[productId] = portfolio.cash + exposure[productId];
		pockets[productId] = {
			...header,
			productId,
			portfolio,
			realizedPnl: 0,
			fees: q,
			enteredAt: q ? T : null,
			lastTradeAt: q ? T : null,
			dailyRiskWindow: { openingEquity: 10000, utcDayStart: 1797984000000 },
			pending: null,
			protection: q
				? { side: "LONG", enteredAt: T, averagePrice: 101, stopLossPrice: 98 }
				: null,
			...prior?.[productId],
			revision,
			closeAt,
			previousMark: { price, candleClosedAt: closeAt },
			lastDailyPnl: equity[productId] - 10000,
		};
	}
	return { ...header, revision, closeAt, pockets, equity, exposure };
}
export const publish = {
	type: "PUBLISH",
	trialId,
	hash,
	book: book(),
	publishedAt: slot - 1,
} as const;
export function frame(productId: string, bid = 98, size = 4, slotAt = slot) {
	const level = (px: number, sz: number) => ({
		px: String(px),
		sz: String(sz),
		n: 1,
	});
	return {
		type: "BOOK",
		trialId,
		hash,
		revision: 15,
		productId,
		enteredAt: T,
		slotAt,
		sentAt: slotAt + 30,
		receivedAt: slotAt + 100,
		raw: {
			coin: productId.slice(0, -4),
			time: slotAt + 50,
			levels: [[level(bid, 1), level(bid - 2, size)], [level(bid + 1, 5)]],
		},
	} as const;
}
export function fill(productId: string, price = 97): StopDepthFill {
	const quantity = productId === eth ? 2 : 3,
		fee = price * quantity * 0.0006,
		realizedPnl = (price - 101) * quantity - fee,
		cash = 10000 + realizedPnl;
	return {
		productId,
		side: "SELL",
		quantity,
		price,
		fee,
		cash,
		equity: cash,
		realizedPnl,
		fees: quantity + fee,
		lastTradeAt: slot + 100,
		lastDailyPnl: cash - 10000,
	};
}
