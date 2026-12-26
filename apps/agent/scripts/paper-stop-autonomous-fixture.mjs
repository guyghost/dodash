import { ABC_PROTOCOL } from "@dodash/models";
import { dayBatches } from "./paper-stop-day-engine.mjs";

export function autonomousRequest(
	startAt,
	now,
	positionFor,
	contact = () => false,
) {
	return async (url, options) => {
		if (
			url !== "https://api.hyperliquid.xyz/info" ||
			options.method !== "POST" ||
			options.redirect !== "error" ||
			options.credentials !== "omit"
		)
			throw Error("INVALID_SOURCE");
		const query = JSON.parse(options.body);
		let raw;
		if (query.type === "candleSnapshot") {
			const revision = (query.req.endTime + 1 - startAt) / intervalMs;
			const index = ABC_PROTOCOL.products.indexOf(`${query.req.coin}-USD`);
			raw = autonomousCandles(startAt, revision)[index];
			if (
				!raw ||
				query.req.interval !== "5m" ||
				query.req.startTime !== raw[0].t
			)
				throw Error("INVALID_SOURCE");
		} else if (query.type === "l2Book") {
			const slotAt = Math.floor(now() / 5000) * 5000;
			const productId = `${query.coin}-USD`;
			const position = { ...positionFor(productId), productId };
			raw = autonomousBook(position, slotAt, contact(position, slotAt));
		} else throw Error("INVALID_SOURCE");
		// Remain usable with Node's entire fetch API disabled, including Response.
		return {
			status: 200,
			redirected: false,
			body: new Blob([JSON.stringify(raw)]).stream(),
		};
	};
}

// Only the synthetic market is shared with STOP_DAY. Shift its clock, not a
// decision or book. A renewed segment extends the final close with flat bars.
const day = dayBatches();
const { intervalMs } = ABC_PROTOCOL;
export function autonomousCandles(startAt, revision) {
	if (!Number.isSafeInteger(revision) || revision < 1)
		throw Error("INVALID_SOURCE");
	const batch = day[Math.min(revision, day.length) - 1];
	return batch.series.map(({ productId, candles }) =>
		candles.map((bar, i) => {
			const index = revision - candles.length + i;
			const t = startAt + index * intervalMs;
			const last = candles.at(-1);
			const source =
				index >= day.length
					? { ...last, open: last.close, high: last.close, low: last.close }
					: revision > day.length
						? last
						: bar;
			return {
				t,
				T: t + intervalMs - 1,
				s: productId.slice(0, -4),
				i: "5m",
				o: String(source.open),
				h: String(source.high),
				l: String(source.low),
				c: String(source.close),
				v: String(source.volume),
				n: 1,
			};
		}),
	);
}

export function autonomousBook(
	{ productId, stop, quantity },
	slotAt,
	contact = false,
) {
	const tick = productId === "XRP-USD" ? 0.0001 : 0.01;
	const best = Math.floor(stop / tick) + (contact ? -1 : 2);
	const level = (offset, sz) => ({
		px: ((best + offset) * tick).toFixed(4),
		sz: String(sz),
		n: 1,
	});
	return {
		coin: productId.slice(0, -4),
		time: slotAt,
		levels: [
			[level(0, quantity / 2), level(-1, quantity)],
			[level(1, quantity)],
		],
	};
}
