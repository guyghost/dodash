import { consumeP7Depth } from "./p7-prospective-pricing.js";
import { isP7DepthBook } from "./p7-prospective-quote.js";

type Input = Readonly<{
	coin: string;
	slotAt: number;
	sentAt: number;
	receivedAt: number;
	previousBookAt: number | null;
	raw: unknown;
	quantity: number | null;
}>;
type Code =
	| "INVALID_COIN"
	| "INVALID_TIME"
	| "LATE_SEND"
	| "TIMEOUT"
	| "STALE_BOOK"
	| "NON_INCREASING_BOOK"
	| "INVALID_BOOK"
	| "INVALID_QUANTITY"
	| "NUMERIC_RANGE";
const reject = (code: Code) => ({ ok: false, code }) as const;
const time = (n: unknown): n is number =>
	typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const positive = (n: number) => Number.isFinite(n) && n > 0;
function record(
	value: unknown,
	fields: readonly string[],
): value is Record<string, unknown> {
	return (
		!!value &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Object.keys(value).length === fields.length &&
		fields.every((field) => Object.hasOwn(value, field))
	);
}
function decimal(value: unknown) {
	return typeof value === "string" && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)
		? Number(value)
		: NaN;
}
function levels(raw: unknown) {
	if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) return null;
	const result = [];
	for (const level of raw) {
		if (!record(level, ["px", "sz", "n"]) || !time(level.n) || level.n === 0)
			return null;
		const price = decimal(level.px),
			quantity = decimal(level.sz);
		if (!positive(price) || !positive(quantity)) return null;
		result.push(Object.freeze({ price, quantity }));
	}
	return Object.freeze(result);
}

/** Instantané indicatif : le délai total part du créneau, pas du départ effectif. */
export function resolvePaperStopMarket({
	coin,
	slotAt,
	sentAt,
	receivedAt,
	previousBookAt,
	raw,
	quantity,
}: Input) {
	if (!["BTC", "ETH", "SOL", "XRP"].includes(coin))
		return reject("INVALID_COIN");
	if (
		!time(slotAt) ||
		slotAt % 5000 !== 0 ||
		!time(sentAt) ||
		!time(receivedAt) ||
		sentAt < slotAt ||
		receivedAt < sentAt ||
		(previousBookAt !== null && !time(previousBookAt))
	)
		return reject("INVALID_TIME");
	if (sentAt - slotAt > 500) return reject("LATE_SEND");
	if (receivedAt - slotAt > 2000) return reject("TIMEOUT");
	if (quantity !== null && !positive(quantity))
		return reject("INVALID_QUANTITY");
	if (!record(raw, ["coin", "time", "levels"])) return reject("INVALID_BOOK");
	if (raw.coin !== coin) return reject("INVALID_COIN");
	const bookAt = raw.time;
	if (!time(bookAt) || bookAt > receivedAt) return reject("INVALID_TIME");
	if (receivedAt - bookAt > 2000) return reject("STALE_BOOK");
	if (previousBookAt !== null && bookAt <= previousBookAt)
		return reject("NON_INCREASING_BOOK");
	if (!Array.isArray(raw.levels) || raw.levels.length !== 2)
		return reject("INVALID_BOOK");
	const bids = levels(raw.levels[0]),
		asks = levels(raw.levels[1]);
	if (!bids || !asks) return reject("INVALID_BOOK");
	const book = Object.freeze({ bids, asks });
	const bid = bids[0]!.price,
		ask = asks[0]!.price;
	if (!isP7DepthBook(book) || bid >= ask) return reject("INVALID_BOOK");
	const mid = (bid + ask) / 2,
		spreadBps = ((ask - bid) / mid) * 10_000;
	if (!positive(mid) || !positive(spreadBps)) return reject("NUMERIC_RANGE");
	let sellVwap: number | null = null,
		buyVwap: number | null = null;
	if (quantity !== null) {
		const sell = consumeP7Depth(book, "SELL", quantity),
			buy = consumeP7Depth(book, "BUY", quantity);
		if (
			(!sell.ok && sell.reason !== "INSUFFICIENT_DEPTH") ||
			(!buy.ok && buy.reason !== "INSUFFICIENT_DEPTH")
		)
			return reject("NUMERIC_RANGE");
		if (sell.ok) sellVwap = sell.vwap;
		if (buy.ok) buyVwap = buy.vwap;
	}
	return { ok: true, bookAt, book, mid, spreadBps, sellVwap, buyVwap } as const;
}
