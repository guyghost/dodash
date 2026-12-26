import { eth } from "./paper-stop-depth-settlement.fixture.js";
import type {
	StopDepthBook,
	StopDepthPocket,
} from "./paper-stop-depth-settlement.types.js";
import {
	marketRelayPublication,
	resolveStopMarketRelay,
} from "./paper-stop-market-relay.js";
import type {
	StopMarketRelayEvent as Event,
	StopMarketRelayState as State,
} from "./paper-stop-market-relay.types.js";
import {
	hash,
	ids,
	nextHash,
	sale,
	sample,
	source,
	T,
} from "./paper-stop-market-window.fixture.js";
export const D = T + 300000,
	beginAt = D + 60000;
export function native(revision: number, b: StopDepthBook = source([eth])) {
	const closeAt = T + (revision - 12) * 300000;
	const candles = Object.fromEntries(
		ids.map((id) => [
			id,
			Array.from({ length: 200 }, (_, i) => ({
				start: closeAt + (i - 200) * 300000,
				open: 100,
				close: 100,
				low: 100,
				high: 100,
				volume: 10,
			})),
		]),
	);
	const pockets = Object.fromEntries(
		ids.map(
			(id) =>
				[
					id,
					{
						...b.pockets[id]!,
						closeAt,
						revision,
						previousMark: { price: 100, candleClosedAt: closeAt },
						previousIndicators: { candleClosedAt: closeAt - 300000 },
					},
				] as const,
		),
	);
	const decisions = ids.map((id) => {
		const p = pockets[id]!;
		return {
			productId: id,
			closeAt,
			...p.portfolio,
			realizedPnl: p.realizedPnl,
			lastTradeAt: p.lastTradeAt,
			protection: p.protection,
			equity: b.equity[id],
			dailyPnl: p.lastDailyPnl,
			reservation: 0,
			order: null,
			settlements: [],
			admission: "NO_ACTION",
		};
	});
	return {
		book: { ...b, pockets, candles, revision, closeAt },
		decisions,
		operations: [],
		omissions: [],
	};
}
export const start = (step = native(12)) =>
	({
		type: "START",
		sessionId: "test",
		now: T + 73205,
		step,
		hash,
		sourceHash: hash,
		traceHash: hash,
		checkpointHash: hash,
	}) as const;
export function reserve(s: State) {
	return {
		type: "RESERVE",
		productId: eth,
		enteredAt: T,
		revision: s.revision,
		generation: s.generation,
		parentHash: s.hash,
		now: s.nextAt!,
		slotAt: s.nextAt!,
	} as const;
}
export function reply(s: State, hit = false, size = 4) {
	const key = reserve(s),
		at = key.slotAt;
	return {
		...key,
		...sample(eth, at, hit ? 98 : 100, size),
		fill: hit && size >= 1 ? sale(eth, at) : null,
	} as const;
}
export function until(s: State, at: number) {
	while (s.nextAt !== null && s.nextAt < at) {
		s = resolveStopMarketRelay(s, reserve(s));
		if (s.status === "failed") throw Error(s.code);
		s = resolveStopMarketRelay(s, reply(s));
		if (s.status === "failed") throw Error(s.code);
	}
	return s;
}
export function begin(s: State) {
	const now = s.closeAt + 360000;
	return resolveStopMarketRelay(until(s, now), {
		type: "BEGIN",
		now,
		connectorHash: hash,
	});
}
export const result = (
	s: State,
	step: Extract<Event, { type: "RESULT" }>["step"] = native(s.revision + 1),
	now = s.lastAt,
) => ({ type: "RESULT", step, token: s.token!, now, hash: nextHash }) as const;
export const publish = (s: State, now = s.lastAt) =>
	({
		type: "PUBLISH",
		book: marketRelayPublication(s) ?? s.candidate!.book,
		token: s.token!,
		now,
		hash: nextHash,
	}) as const;
export function closure() {
	const prior = source([eth]),
		old = prior.pockets[eth]!,
		clientOrderId = "close",
		price = 99,
		quantity = 2,
		fee = price * quantity * 0.0006,
		cash = old.portfolio.cash + price * quantity - fee;
	const p: StopDepthPocket = {
		...old,
		portfolio: { cash, positionQuantity: 0, averagePrice: 0 },
		protection: null,
		enteredAt: null,
		lastTradeAt: D + 1,
		lastDailyPnl: cash - 10000,
		realizedPnl: cash - 10000,
		fees: old.fees + fee,
	};
	const step = native(13, {
		...prior,
		pockets: { ...prior.pockets, [eth]: p },
		equity: { ...prior.equity, [eth]: cash },
		exposure: { ...prior.exposure, [eth]: 0 },
	});
	const order = {
			clientOrderId,
			quantity,
			side: "SELL",
			type: "MARKET",
			limitPrice: null,
		},
		settlement = {
			clientOrderId,
			quantity,
			price,
			fee,
			executedAt: D + 1,
			parentClose: D,
			outcome: "FILLED",
			protection: null,
		};
	return {
		...step,
		decisions: step.decisions.map((row) =>
			row.productId === eth
				? { ...row, order, admission: "APPROVED", settlements: [settlement] }
				: row,
		),
		operations: [
			{ product: eth, kind: "SETTLEMENT", id: "settle:close", settlement },
			{ product: eth, kind: "ADMISSION", id: "order:close", order },
		],
	};
}
