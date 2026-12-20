import { ABC_CONTINUOUS, paperAbcPilotRequests } from "@dodash/models";
import { fixtureBatch } from "./abc-lab/probe.js";

const { intervalMs } = ABC_CONTINUOUS;
// Simulate just the C2 observations, including the connector candle. No transport.
export function responses(index: number) {
	const requests = paperAbcPilotRequests(index)!;
	return fixtureBatch(index).series.map(({ candles }, i) =>
		candles.map(({ start, open, high, low, close, volume }) => ({
			t: start,
			T: start + intervalMs - 1,
			s: requests[i]!.req.coin,
			i: requests[i]!.req.interval,
			o: String(open),
			h: String(high),
			l: String(low),
			c: String(close),
			v: String(volume),
			n: 1,
		})),
	);
}
