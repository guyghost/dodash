import type {
	StopPortfolioBook,
	StopPortfolioEvent,
} from "./paper-stop-portfolio.types.js";
export const eth = "ETH-USD",
	xrp = "XRP-USD",
	slotAt = Date.UTC(2026, 11, 23, 12, 20);
function book(revision: 15 | 16): StopPortfolioBook {
	const closeAt = revision === 15 ? slotAt - 300_000 : slotAt;
	return {
		revision,
		closeAt,
		hash: (revision === 15 ? "a" : "b").repeat(64),
		pockets: ["BTC-USD", eth, "SOL-USD", xrp].map((productId) => {
			const positionQuantity =
				productId === eth ? 2 : productId === xrp ? -3 : 0;
			const enteredAt = slotAt - 300_000;
			return {
				productId,
				positionQuantity,
				revision,
				closeAt,
				enteredAt: positionQuantity ? enteredAt : null,
				pending: false,
				protection: positionQuantity
					? {
							productId,
							side: positionQuantity > 0 ? "LONG" : "SHORT",
							quantity: Math.abs(positionQuantity),
							stop: positionQuantity > 0 ? 100 : 10,
							enteredAt,
						}
					: null,
			};
		}),
	};
}
export const publish = {
	type: "PUBLISH",
	trialId: "both",
	book: book(15),
	publishedAt: slotAt - 1,
} as const satisfies StopPortfolioEvent;
export const begin = { type: "BEGIN", now: slotAt } as const;
export const result = {
	type: "RESULT",
	book: book(16),
	parent: publish.book.hash,
	publishedAt: slotAt + 30_000,
	token: {
		trialId: "both",
		revision: 15,
		hash: publish.book.hash,
		generation: 1,
	},
} as const satisfies StopPortfolioEvent;
export function frame(productId: string, hit = true, sz = 10, at = slotAt) {
	const bid = productId === eth ? (hit ? 100 : 101) : hit ? 9 : 8;
	const level = (px: number) => [{ px: String(px), sz: String(sz), n: 1 }];
	return {
		type: "BOOK",
		productId,
		revision: 15,
		generation: 1,
		slotAt: at,
		sentAt: at + 1,
		receivedAt: at + (productId === eth ? 30 : 20),
		raw: {
			coin: productId.slice(0, -4),
			time: at + 5,
			levels: [level(bid), level(bid + 1)],
		},
	} as const satisfies StopPortfolioEvent;
}
