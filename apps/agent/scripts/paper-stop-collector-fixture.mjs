import { ABC_PROTOCOL } from "@dodash/models";
import { deliveryBatches } from "../test/stop-cloud/economy.mjs";
import { collectorRequests } from "./paper-stop-collector-engine.mjs";

// Only the synthetic OHLCV pattern is reused. Generate timestamps from the
// requested grid; no historical book, execution or protection is injected.
export function syntheticCollectorResponses(revision, start) {
	const requests = collectorRequests(revision, start);
	const batches = deliveryBatches();
	return requests.map(({ req }, index) => {
		const bars =
			revision === 12
				? batches
						.slice(0, 12)
						.flatMap(({ series }, i) =>
							i ? [series[index].candles.at(-1)] : series[index].candles,
						)
				: batches[12].series[index].candles;
		return bars.map(({ open, high, low, close, volume }, i) => {
			const t = req.startTime + i * ABC_PROTOCOL.intervalMs;
			return {
				t,
				T: t + ABC_PROTOCOL.intervalMs - 1,
				s: req.coin,
				i: req.interval,
				o: String(open),
				h: String(high),
				l: String(low),
				c: String(close),
				v: String(volume),
				n: 1,
			};
		});
	});
}
