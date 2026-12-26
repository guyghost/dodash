import { ABC_PROTOCOL, paperStopShadowRequests } from "@dodash/models";
import { readCandleResponses } from "./abc-candles.mjs";
import { readStopSnapshot } from "./paper-stop-market.mjs";

const { products, intervalMs, warmup } = ABC_PROTOCOL;
// The only dispatch capability comes from an already committed reservation.
// A reservation is consumed even if the transport never returns.
export function createMarketWindowReader(start, request, now) {
	const initial = paperStopShadowRequests(start);
	if (!initial || typeof request !== "function") throw Error("INVALID_SOURCE");
	const controller = new AbortController();
	const { signal } = controller;
	const close = () => controller.abort();
	const used = new Set();
	let limited = false;
	async function read(state, productId) {
		const pending = state.inFlight.find((p) => p.productId === productId);
		const body = initial[products.indexOf(productId)];
		if (!pending || !body || state.startAt !== start || signal.aborted)
			throw Error("INVALID_JOURNAL");
		const { kind, revision, slotAt, reservedAt } = pending;
		const key = JSON.stringify([kind, revision, productId, slotAt]);
		if (used.has(key)) throw Error("INVALID_JOURNAL");
		used.add(key);
		const latest =
			slotAt + (kind === "CANDLE" && revision === 12 ? 60000 : 500);
		let expired = false;
		async function send(url, options) {
			signal.throwIfAborted();
			const at = now();
			if (at < reservedAt || at > latest) {
				expired = true;
				throw Error("EXPIRED");
			}
			const response = await request(url, options);
			// A late response cannot overwrite a STOP that already cancelled the batch.
			if (response.status === 429 && !signal.aborted) {
				limited = true;
				close();
			}
			if (signal.aborted) void response.body?.cancel().catch(() => {});
			return response;
		}
		if (kind === "L2") {
			const frame = await readStopSnapshot(body.req.coin, slotAt, {
				request: send,
				now,
				signal,
			});
			return frame.raw ? frame : null;
		}
		const { type, req } = body;
		const candle =
			revision === 12
				? body
				: {
						type,
						req: {
							...req,
							startTime: req.endTime + 1 - intervalMs,
							endTime: req.endTime + intervalMs,
						},
					};
		const result = await readCandleResponses([candle], send, signal).catch(
			() => null,
		);
		if (expired) throw Error("EXPIRED");
		const rows = result?.[0];
		return Array.isArray(rows) &&
			rows.length === (revision === 12 ? warmup + 12 : 2)
			? rows
			: null;
	}
	return { read, close, limited: () => limited };
}
