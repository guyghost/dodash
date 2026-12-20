import {
	ABC_CONTINUOUS,
	type ContinuousBatch,
	type ContinuousSeries,
	continuousBatch,
	validateContinuousBatch,
} from "./paper-abc-continuous.js";

import {
	ABC_EXPERIMENT,
	validateExperimentBatch,
} from "./paper-abc-experiment.calendar.js";

const { products, warmup, intervalMs } = ABC_CONTINUOUS;
type Calendar = typeof ABC_CONTINUOUS | typeof ABC_EXPERIMENT;

export function paperAbcPilotRequests(cursor: number) {
	return campaignRequests(ABC_CONTINUOUS, cursor);
}
export function experimentRequests(cursor: number) {
	return campaignRequests(ABC_EXPERIMENT, cursor);
}
/** Corps publics uniquement. endTime est inclusif ; aucune bougie en cours. */
function campaignRequests({ firstClose, count }: Calendar, cursor: number) {
	if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= count)
		return null;
	const close = firstClose + cursor * intervalMs;
	return requestsAt(close, cursor === 0 ? warmup + 1 : 2);
}
function requestsAt(close: number, length: number) {
	const startTime = close - length * intervalMs;
	return products.map((product) => ({
		type: "candleSnapshot" as const,
		req: {
			coin: product.slice(0, -4),
			interval: "5m" as const,
			startTime,
			endTime: close - 1,
		},
	}));
}

function decimal(value: unknown) {
	return typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)
		? Number(value)
		: NaN;
}

function decodeRow(value: unknown, coin: string, start: number, now: number) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const row = value as Record<string, unknown>;
	if (
		Object.keys(row).length !== 10 ||
		row.s !== coin ||
		row.i !== "5m" ||
		row.t !== start ||
		row.T !== start + intervalMs - 1 ||
		start + intervalMs > now ||
		typeof row.n !== "number" ||
		!Number.isSafeInteger(row.n) ||
		row.n < 0
	)
		return null;
	const open = decimal(row.o),
		high = decimal(row.h),
		low = decimal(row.l),
		close = decimal(row.c),
		volume = decimal(row.v);
	if (
		![open, high, low, close, volume].every(Number.isFinite) ||
		low <= 0 ||
		low > Math.min(open, close) ||
		high < Math.max(open, close)
	)
		return null;
	return { start, open, high, low, close, volume };
}

type MarketInput = {
	cursor: number;
	previous: ContinuousBatch | null;
	responses: readonly unknown[];
	now: number;
};
export function decodePaperAbcPilotMarket(input: MarketInput) {
	return decodeCampaign(ABC_CONTINUOUS, input);
}
export function decodeExperimentMarket(input: MarketInput) {
	return decodeCampaign(ABC_EXPERIMENT, input);
}
/** Ne jamais trier, compléter ou tronquer les réponses pour former un lot. */
function decodeCampaign(
	calendar: Calendar,
	{ cursor, previous, responses, now }: MarketInput,
): ContinuousBatch | "SOURCE_UNAVAILABLE" | "INVALID_GRID" {
	const validate =
		calendar === ABC_CONTINUOUS
			? validateContinuousBatch
			: validateExperimentBatch;
	const requests = campaignRequests(calendar, cursor);
	const close = calendar.firstClose + cursor * intervalMs;
	if (
		!requests ||
		!Number.isSafeInteger(now) ||
		now < 0 ||
		now > 8_640_000_000_000_000 ||
		!Array.isArray(responses) ||
		responses.length > products.length ||
		(cursor === 0
			? previous !== null
			: !previous || validate(previous, close - intervalMs) !== "BATCH_READY")
	)
		return "INVALID_GRID";

	const batch = decodeSeries(requests, previous, responses, now);
	if (typeof batch === "string") return batch;
	const status = validate(batch, close, previous);
	return status === "BATCH_READY" ? batch : status;
}

// One public observation only. Never move the campaign clock or a candle timestamp.
export function publicPilotRequests(now: number) {
	if (!Number.isSafeInteger(now) || now > 8640000000000000) return null;
	const close = Math.floor((now - 60000) / intervalMs) * intervalMs;
	return close >= (warmup + 1) * intervalMs
		? requestsAt(close, warmup + 1)
		: null;
}
export function decodePublicPilot(now: number, responses: readonly unknown[]) {
	const requests = publicPilotRequests(now);
	if (
		!requests ||
		!Array.isArray(responses) ||
		responses.length > products.length
	)
		return "INVALID_GRID";
	return decodeSeries(requests, null, responses, now);
}
function decodeSeries(
	requests: ReturnType<typeof requestsAt>,
	previous: ContinuousBatch | null,
	responses: readonly unknown[],
	now: number,
): ContinuousBatch | "SOURCE_UNAVAILABLE" | "INVALID_GRID" {
	const close = requests[0]!.req.endTime + 1;
	let missing = false;
	const series: ContinuousSeries[] = [];
	for (const [i, productId] of products.entries()) {
		const raw: unknown = responses[i];
		if (raw == null || (Array.isArray(raw) && raw.length === 0)) continue;
		const { coin, startTime } = requests[i]!.req;
		const expected = (close - startTime) / intervalMs;
		if (
			!Array.isArray(raw) ||
			raw.length < expected - 1 ||
			raw.length > expected
		)
			return "INVALID_GRID";
		if (raw.length !== expected) missing = true;
		const candles = [];
		for (let n = 0; n < raw.length; n++) {
			const bar = decodeRow(raw[n], coin, startTime + n * intervalMs, now);
			if (!bar) return "INVALID_GRID";
			// Une autre réponse absente ne doit pas masquer un raccord révisé.
			if (n === 0 && previous) {
				const last = previous.series[i]!.candles.at(-1)!;
				if (
					bar.open !== last.open ||
					bar.high !== last.high ||
					bar.low !== last.low ||
					bar.close !== last.close ||
					bar.volume !== last.volume
				)
					return "INVALID_GRID";
			}
			candles.push(bar);
		}
		series.push({ productId, candles });
	}
	return missing || series.length !== products.length
		? "SOURCE_UNAVAILABLE"
		: continuousBatch(series);
}
