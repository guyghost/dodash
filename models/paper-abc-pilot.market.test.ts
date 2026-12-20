import { describe, expect, it } from "vitest";
import {
	ABC_CONTINUOUS,
	type ContinuousBatch,
	validateContinuousBatch,
} from "./paper-abc-continuous.js";
import {
	decodePaperAbcPilotMarket as decode,
	decodePublicPilot,
	publicPilotRequests,
	paperAbcPilotRequests as requests,
} from "./paper-abc-pilot.market.js";

const {
	archiveStart,
	firstClose,
	intervalMs,
	endAt,
	count,
	startAt,
	products,
} = ABC_CONTINUOUS;
function snapshots(cursor = 0) {
	return requests(cursor)!.map(({ req: { coin, startTime, endTime } }) =>
		Array.from({ length: (endTime + 1 - startTime) / intervalMs }, (_, i) => {
			const t = startTime + i * intervalMs;
			return {
				s: coin,
				i: "5m",
				t,
				T: t + intervalMs - 1,
				o: "9.9",
				h: "10.25",
				l: "9.5",
				c: "10.0",
				v: "0",
				n: 1,
			};
		}),
	);
}
function first(responses: readonly unknown[] = snapshots(), now = firstClose) {
	return decode({ cursor: 0, previous: null, responses, now });
}
function ready(result: ReturnType<typeof first>): ContinuousBatch {
	if (typeof result === "string") throw Error(result);
	return result;
}

describe("P1.9 V2 — requêtes et réponses Hyperliquid injectées", () => {
	it("borne quatre requêtes, 201 bougies puis 2 avec raccord, sans dépasser la fin", () => {
		expect(requests(0)).toEqual(
			["BTC", "ETH", "SOL", "XRP"].map((coin) => ({
				type: "candleSnapshot",
				req: {
					coin,
					interval: "5m",
					startTime: archiveStart,
					endTime: firstClose - 1,
				},
			})),
		);
		expect(firstClose - archiveStart).toBe(201 * intervalMs);
		expect(requests(1)?.[0]?.req).toMatchObject({
			startTime: startAt,
			endTime: firstClose + intervalMs - 1,
		});
		expect(requests(count - 1)?.[3]?.req).toMatchObject({
			startTime: endAt - 2 * intervalMs,
			endTime: endAt - 1,
		});
		for (const cursor of [-1, 0.5, NaN, Infinity, count, count + 1]) {
			expect(requests(cursor)).toBeNull();
			expect(
				decode({ cursor, previous: null, responses: [], now: endAt }),
			).toBe("INVALID_GRID");
		}
	});
	it("décode les quatre séries sans mutation puis valide le lot suivant après reprise", () => {
		const responses = snapshots();
		const previous = ready(first(responses));
		expect(responses).toEqual(snapshots());
		expect(previous.series.map((s) => s.productId)).toEqual(products);
		expect(previous.series[0]?.candles[0]).toEqual({
			start: archiveStart,
			open: 9.9,
			high: 10.25,
			low: 9.5,
			close: 10,
			volume: 0,
		});
		const now = firstClose + intervalMs;
		const batch = ready(
			decode({
				cursor: 1,
				previous: structuredClone(previous),
				responses: snapshots(1),
				now,
			}),
		);
		expect(batch.series.map((s) => s.candles.length)).toEqual([2, 2, 2, 2]);
		expect(validateContinuousBatch(batch, now, previous)).toBe("BATCH_READY");
	});
	it("distingue réponse absente ou dernière clôture non publiée d’un trou", () => {
		const rows = snapshots();
		for (const absent of [[], undefined, null])
			expect(first([absent, ...rows.slice(1)])).toBe("SOURCE_UNAVAILABLE");
		expect(first([])).toBe("SOURCE_UNAVAILABLE");
		rows[1]!.pop();
		expect(first(rows)).toBe("SOURCE_UNAVAILABLE");
		rows[1]!.pop();
		expect(first(rows)).toBe("INVALID_GRID");
	});
	it("refuse un raccord révisé même si un autre actif manque et exige la preuve précédente exacte", () => {
		const previous = ready(first());
		const responses = snapshots(1);
		const input = {
			cursor: 1,
			previous,
			responses,
			now: firstClose + intervalMs,
		};
		expect(decode({ ...input, previous: null })).toBe("INVALID_GRID");
		expect(
			decode({ ...input, previous: { ...previous, fingerprint: "" } }),
		).toBe("INVALID_GRID");
		expect(decode({ ...input, cursor: 0 })).toBe("INVALID_GRID");
		responses[2]!.pop();
		expect(decode(input)).toBe("SOURCE_UNAVAILABLE");
		responses[2]![0]!.v = "1";
		expect(decode(input)).toBe("INVALID_GRID");
		responses[0] = [];
		expect(decode(input)).toBe("INVALID_GRID");
	});
	it("rejette les clôtures futures, les horloges invalides et les réponses en excès", () => {
		const rows = snapshots();
		for (const now of [firstClose - 1, NaN, Infinity, firstClose + 0.5])
			expect(first(rows, now)).toBe("INVALID_GRID");
		expect(first([...rows, []])).toBe("INVALID_GRID");
		rows[0]!.push(snapshots(1)[0]![1]!);
		expect(first(rows, endAt)).toBe("INVALID_GRID");
	});
	it("ne réordonne ni les actifs ni les bougies ; refuse doublons et trous intérieurs", () => {
		const rows = snapshots();
		expect(first(rows.toReversed())).toBe("INVALID_GRID");
		const series = rows[2]!;
		series.reverse();
		expect(first(rows)).toBe("INVALID_GRID");
		series.reverse();
		series[51] = series[50]!;
		expect(first(rows)).toBe("INVALID_GRID");
		series.splice(51, 1);
		expect(first(rows)).toBe("INVALID_GRID");
	});
	it.each([
		{ s: "SOL" },
		{ i: "1m" },
		{ T: firstClose },
		{ n: -1 },
		{ n: 0.1 },
		{ o: 10 },
		{ o: "" },
		{ h: "9.99" },
		{ l: "0" },
		{ v: "-1" },
		{ o: "1e1" },
		{ o: " 10" },
		{ v: "9".repeat(400) },
		{ extra: 1 },
	])("rejette la bougie mal formée %j", (patch) => {
		const rows = snapshots();
		Object.assign(rows[0]![0]!, patch);
		expect(first(rows)).toBe("INVALID_GRID");
	});
});

it("P1.9b — observe une clôture réelle distincte du calendrier de campagne après une minute", () => {
	const close = Date.UTC(2026, 11, 20, 1, 10),
		now = close + 60000;
	expect(publicPilotRequests(now - 1)?.[0]?.req.endTime).toBe(
		close - intervalMs - 1,
	);
	expect(publicPilotRequests(now)?.[0]?.req).toEqual({
		coin: "BTC",
		interval: "5m",
		startTime: close - 201 * intervalMs,
		endTime: close - 1,
	});
	const raw = snapshots().map((rows) =>
		rows.map((r) => ({
			...r,
			t: r.t - firstClose + close,
			T: r.T - firstClose + close,
		})),
	);
	expect(ready(decodePublicPilot(now, raw)).close).toBe(close);
	expect(first(raw)).toBe("INVALID_GRID");
	expect(decodePublicPilot(now - 1, raw)).toBe("INVALID_GRID");
	expect(decodePublicPilot(now, raw.slice(1))).toBe("INVALID_GRID");
	expect(decodePublicPilot(now, raw.slice(0, 3))).toBe("SOURCE_UNAVAILABLE");
	expect(decodePublicPilot(NaN, raw)).toBe("INVALID_GRID");
	raw[2]!.pop();
	expect(decodePublicPilot(now, raw)).toBe("SOURCE_UNAVAILABLE");
});
