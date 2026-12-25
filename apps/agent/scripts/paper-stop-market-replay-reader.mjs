import {
	ABC_CONTINUOUS,
	initialPaperStopObserver,
	initialStopMarketReplay,
	paperStopShadowRequests,
	resolvePaperStopMarket,
	resolvePaperStopObserver,
	resolveStopMarketReplay,
} from "@dodash/models";
import { readCandleResponses } from "./abc-candles.mjs";

const { products, intervalMs, warmup } = ABC_CONTINUOUS;
const cadenceMs = 5000;

// The caller commits each reservation first. No ambient fetch: even the public
// path must explicitly supply the transport after the session is admitted.
export function createMarketReplayReader(start, request, now = Date.now) {
	const requests = paperStopShadowRequests(start);
	if (
		!requests ||
		resolveStopMarketReplay(initialStopMarketReplay(), {
			type: "START",
			now: start,
		}).status !== "collecting" ||
		typeof request !== "function" ||
		typeof now !== "function"
	)
		throw Error("UNAVAILABLE");
	const closeAt = requests[0].req.endTime + 1;
	const candles = new Set(),
		books = new Map();
	const controller = new AbortController(),
		{ signal } = controller;
	let limited = false,
		publication = null;
	const close = () => controller.abort();
	async function send(url, options) {
		signal.throwIfAborted();
		const response = await request(url, options);
		if (response.status === 429) {
			// Publish the reason synchronously, before cancelling any sibling stream.
			limited = true;
			close();
			void response.body?.cancel().catch(() => {});
		}
		return response;
	}
	async function candle(productId) {
		if (limited) throw Error("RATE_LIMIT");
		const body = requests[products.indexOf(productId)];
		if (
			signal.aborted ||
			publication !== null ||
			!body ||
			candles.has(productId)
		)
			throw Error("UNAVAILABLE");
		candles.add(productId);
		try {
			const at = now();
			if (
				!Number.isSafeInteger(at) ||
				at < start ||
				at - start > 45000 ||
				at > closeAt + 120000
			)
				throw Error("UNAVAILABLE");
			const [raw] = await readCandleResponses([body], send, signal);
			if (signal.aborted || !Array.isArray(raw) || raw.length !== warmup + 12)
				throw Error("UNAVAILABLE");
			return raw;
		} catch {
			throw Error(limited ? "RATE_LIMIT" : "UNAVAILABLE");
		}
	}
	function reserve(productId, slotAt, publishedAt, position) {
		if (
			signal.aborted ||
			!products.includes(productId) ||
			!Number.isSafeInteger(publishedAt) ||
			publishedAt < start ||
			publishedAt - start > 45000 ||
			(publication !== null && publication !== publishedAt) ||
			!Number.isSafeInteger(slotAt) ||
			slotAt % cadenceMs !== 0 ||
			slotAt >= closeAt + intervalMs
		)
			return null;
		const first = Math.ceil((publishedAt + 1000) / cadenceMs) * cadenceMs;
		if (
			slotAt < first ||
			slotAt >= first + 12 * cadenceMs ||
			(position === null && slotAt !== first)
		)
			return null;
		let track = books.get(productId);
		if (!track) {
			let observer = null;
			if (position !== null) {
				if (
					!position ||
					(position.productId !== undefined && position.productId !== productId)
				)
					return null;
				observer = resolvePaperStopObserver(initialPaperStopObserver(), {
					type: "START",
					position: { ...position, productId, publishedAt },
					start: closeAt,
					cadenceMs,
				});
				if (observer.status !== "watching") return null;
			}
			track = { observer, lastSlot: null, busy: false };
			books.set(productId, track);
			publication = publishedAt;
		} else {
			const old = track.observer?.position;
			if (
				track.busy ||
				slotAt <= track.lastSlot ||
				track.observer?.status !== "watching" ||
				!position ||
				(position.productId !== undefined &&
					position.productId !== productId) ||
				["side", "quantity", "stop", "enteredAt"].some(
					(k) => position[k] !== old[k],
				)
			)
				return null;
		}
		track.lastSlot = slotAt;
		track.busy = true;
		return track;
	}
	async function book(productId, slotAt, publishedAt, position) {
		if (limited) throw Error("RATE_LIMIT");
		const track = reserve(productId, slotAt, publishedAt, position);
		if (!track) return null;
		try {
			const sentAt = now();
			if (
				!Number.isSafeInteger(sentAt) ||
				sentAt < slotAt ||
				sentAt - slotAt > 500
			)
				return null;
			const coin = productId.slice(0, -4);
			const deadline = AbortSignal.timeout(2000 - (sentAt - slotAt));
			const [raw] = await readCandleResponses(
				[{ type: "l2Book", coin }],
				send,
				AbortSignal.any([signal, deadline]),
			);
			if (signal.aborted) throw Error("UNAVAILABLE");
			const receivedAt = now();
			const quote = resolvePaperStopMarket({
				coin,
				slotAt,
				sentAt,
				receivedAt,
				previousBookAt: track.observer?.lastBookAt ?? null,
				quantity: null,
				raw,
			});
			if (!quote.ok || quote.bookAt < publishedAt) return null;
			const { book: depth, bookAt, spreadBps } = quote;
			if (track.observer) {
				const next = resolvePaperStopObserver(track.observer, {
					type: "SAMPLE",
					productId,
					requestAt: slotAt,
					receivedAt,
					bookAt,
					book: depth,
				});
				if (next.status === "failed" || next.code === "MISSED") return null;
				track.observer = next;
			}
			const hit = track.observer?.contact;
			// resolvePaperStopMarket requires exact wire keys at every level. Keep only
			// that validated price frame, never response headers or a rejected payload.
			return {
				slotAt,
				sentAt,
				receivedAt,
				bookAt,
				bid: depth.bids[0].price,
				ask: depth.asks[0].price,
				spreadBps,
				contact: !!hit,
				insufficient: track.observer?.code === "INSUFFICIENT_DEPTH",
				vwap: hit?.vwap ?? null,
				raw,
			};
		} catch {
			if (limited) throw Error("RATE_LIMIT");
			return null;
		} finally {
			track.busy = false;
		}
	}
	return { candle, book, close, limited: () => limited };
}
