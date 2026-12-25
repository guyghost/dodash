import assert from "node:assert/strict";
import {
	ABC_PROTOCOL,
	continuousBatch,
	STOP_SETTLEMENT_HASH,
} from "@dodash/models";

export const depthTrials = Object.freeze([
	"control",
	"eth",
	"both",
	"reverse",
	"deep",
	"thin",
	"miss",
]);
const eth = "ETH-USD",
	xrp = "XRP-USD";
const level = (price, size) => ({ px: String(price), sz: String(size), n: 1 });
// Same best bid and same second price. Only the displayed size changes in deep.
function quote(productId, trialId, hit, time) {
	const isEth = productId === eth;
	const best = hit ? (isEth ? 2369.25 : 2.313) : isEth ? 2387 : 2.331;
	const tick = isEth ? 1 : 0.001;
	const size = isEth ? (trialId === "deep" ? 0.25 : 0.08) : 100;
	const last = trialId === "thin" && isEth ? 0.02 : isEth ? 1 : 500;
	return {
		coin: productId.split("-")[0],
		time,
		levels: [
			[level(best, size), level(best - tick, last)],
			[level(best + tick, 1000)],
		],
	};
}
export function depthObservations(raw15, trialId) {
	assert.ok(depthTrials.includes(trialId));
	const { book } = JSON.parse(raw15);
	const hash = STOP_SETTLEMENT_HASH[15];
	const { revision, closeAt } = book;
	const events = [
		{ type: "PUBLISH", trialId, hash, book, publishedAt: closeAt + 273101 },
	];
	const watching = new Set(trialId === "reverse" ? [xrp, eth] : [eth, xrp]);
	for (let t = 275000; t < ABC_PROTOCOL.intervalMs; t += 5000) {
		const slotAt = closeAt + t;
		for (const productId of watching) {
			const identity = {
				trialId,
				hash,
				revision,
				productId,
				enteredAt: book.pockets[productId].enteredAt,
				slotAt,
			};
			if (trialId === "miss" && productId === eth && t === 275000) {
				events.push({ type: "MISS", ...identity });
				continue;
			}
			const hit =
				trialId !== "control" &&
				!(trialId === "eth" && productId === xrp) &&
				t === (trialId === "eth" ? 290000 : 280000);
			events.push({
				type: "BOOK",
				...identity,
				sentAt: slotAt + 37,
				receivedAt: slotAt + 351,
				raw: quote(productId, trialId, hit, slotAt + 100),
			});
			if (hit) watching.delete(productId);
		}
	}
	return [...events, { type: "SEAL" }];
}
// Deliberately move both closes. A low below the old stop must not sell again.
export function depthBatch(previous, trialId) {
	const { revision, closeAt } = previous;
	assert.ok(revision === 15 || revision === 16);
	return continuousBatch(
		ABC_PROTOCOL.products.map((productId, i) => {
			const prior = previous.candles[productId].at(-1);
			const open = prior.close;
			const close = open * (1 + (revision === 15 ? -1 : 1) * (i + 1) * 0.0001);
			const crossed =
				revision === 15 &&
				trialId !== "control" &&
				(productId === eth || (productId === xrp && trialId !== "eth"));
			const bar = {
				start: closeAt,
				open,
				high: Math.max(open, close) * 1.0001,
				low: crossed ? open * 0.99 : Math.min(open, close) * 0.9999,
				close,
				volume: prior.volume + 1,
			};
			return { productId, candles: [prior, bar] };
		}),
	);
}
