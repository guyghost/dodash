import { ABC_CONTINUOUS, resolvePaperStopMarket } from "@dodash/models";
import { readCandleResponses } from "./abc-candles.mjs";
import { collectorRequests } from "./paper-stop-collector-engine.mjs";
import { readStopSnapshot } from "./paper-stop-market.mjs";

const { products } = ABC_CONTINUOUS;

// The caller commits each reservation before invoking the transport. These
// in-memory keys only prevent a second dispatch, including on HTTP failure.
export function createCollectorMarket(
	start,
	request = globalThis.fetch,
	now = Date.now,
) {
	const batches = new Map();
	try {
		for (const revision of [12, 13])
			batches.set(revision, collectorRequests(revision, start));
	} catch {
		throw Error("UNAVAILABLE");
	}
	const closeAt = batches.get(12)[0].req.endTime + 1;
	const candles = new Set(),
		slots = new Set(),
		previous = new Map();
	const controller = new AbortController();
	const { signal } = controller;
	const stopped = Promise.withResolvers();
	let limited = false;
	function close() {
		controller.abort();
		stopped.resolve(null);
	}
	async function send(url, options) {
		signal.throwIfAborted();
		const response = await request(url, {
			...options,
			signal: AbortSignal.any([signal, options.signal]),
		});
		if (response.status === 429) {
			limited = true;
			close();
		}
		return response;
	}
	async function candle(revision, productId) {
		if (limited) throw Error("RATE_LIMIT");
		const index = products.indexOf(productId);
		const body = batches.get(revision)?.[index];
		if (signal.aborted || !body) throw Error("UNAVAILABLE");
		const key = `${revision}:${index}`;
		if (candles.has(key)) throw Error("UNAVAILABLE");
		candles.add(key);
		try {
			if (
				body?.type !== "candleSnapshot" ||
				body.req?.coin !== productId.slice(0, -4)
			)
				throw Error("UNAVAILABLE");
			const [raw] = await readCandleResponses([body], send, signal);
			if (signal.aborted || !Array.isArray(raw)) throw Error("UNAVAILABLE");
			return raw;
		} catch {
			throw Error(limited ? "RATE_LIMIT" : "UNAVAILABLE");
		}
	}
	async function book(productId, slotAt) {
		if (limited) throw Error("RATE_LIMIT");
		if (
			signal.aborted ||
			!products.includes(productId) ||
			!Number.isSafeInteger(slotAt) ||
			slotAt % 5000 !== 0 ||
			slotAt < closeAt + 350000 ||
			slotAt > closeAt + 405000
		)
			return null;
		const key = `${slotAt}:${productId}`;
		if (slots.has(key)) return null;
		slots.add(key);
		const coin = productId.slice(0, -4);
		// The snapshot helper owns its slot timeout. Also settle promptly on STOP
		// if an injected request ignores the composed cancellation signal.
		const frame = await Promise.race([
			readStopSnapshot(coin, slotAt, { request: send, now }).catch(() => null),
			stopped.promise,
		]);
		if (limited) throw Error("RATE_LIMIT");
		if (signal.aborted || !frame?.raw) return null;
		const quote = resolvePaperStopMarket({
			...frame,
			previousBookAt: previous.get(productId) ?? null,
			quantity: null,
		});
		if (!quote.ok) return null;
		previous.set(productId, quote.bookAt);
		return {
			bookAt: quote.bookAt,
			bid: quote.book.bids[0].price,
			ask: quote.book.asks[0].price,
		};
	}
	return { candle, book, close };
}
