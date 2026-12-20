import { describe, expect, it } from "vitest";
import {
	ABC_CONTINUOUS,
	type ContinuousBatch,
	continuousBatch,
	validateContinuousBatch,
} from "./paper-abc-continuous.js";
import {
	ABC_EXPERIMENT_LOCAL_ID,
	ABC_EXPERIMENT as calendar,
	validateExperimentBatch,
	validExperimentManifest,
} from "./paper-abc-experiment.calendar.js";
import { ABC_HOLDOUT } from "./paper-abc-holdout.js";
import {
	ABC_PILOT,
	initialPaperAbcPilot,
	resolvePaperAbcPilot,
} from "./paper-abc-pilot.js";
import {
	decodeExperimentMarket as decode,
	decodePaperAbcPilotMarket,
	paperAbcPilotRequests,
	experimentRequests as requests,
} from "./paper-abc-pilot.market.js";
import { BREAKOUT_HOLDOUT } from "./paper-breakout-holdout.js";

const interval = 300_000,
	start = Date.UTC(2027, 0, 23),
	end = Date.UTC(2027, 0, 30);
function snapshots(cursor: number, first = start) {
	const length = cursor === 0 ? 201 : 2;
	return ["BTC", "ETH", "SOL", "XRP"].map((s, i) =>
		Array.from({ length }, (_, n) => {
			const t = first + (cursor + 1 - length + n) * interval;
			return {
				s,
				i: "5m",
				t,
				T: t + interval - 1,
				o: "10",
				h: "11",
				l: "9",
				c: "10.25",
				v: String(i + t / interval),
				n: 2,
			};
		}),
	);
}
function ready(batch: ReturnType<typeof decode>): ContinuousBatch {
	if (typeof batch === "string") throw Error(batch);
	return batch;
}
describe("P1.9d V1 — calendrier UTC et lectures préparées, sans réseau", () => {
	it("réserve un manifeste exact et trois livres distincts sans accepter le run sur le pilote de février", () => {
		expect(calendar).toMatchObject({
			runId: "ABC-EXP-20270123-v1",
			version: "P1.9d-v1",
			mode: "PAPER_ONLY",
			startAt: start,
			endAt: end,
			archiveStart: Date.UTC(2027, 0, 22, 7, 20),
			firstClose: start + interval,
			warmup: 200,
			count: 2016,
			intervalMs: interval,
		});
		expect(ABC_EXPERIMENT_LOCAL_ID).toBe("LOCAL-ABC-EXP-20270123-v1");
		expect(calendar.namespace).not.toBe(ABC_PILOT.namespace);
		expect(Object.values(calendar.books)).toEqual(
			["A", "B", "C"].map((id) => `${calendar.runId}:${id}`),
		);
		expect(
			validExperimentManifest(
				Object.fromEntries(Object.entries(structuredClone(calendar)).reverse()),
			),
		).toBe(true);
		expect(
			resolvePaperAbcPilot({
				manifest: calendar as unknown as typeof ABC_PILOT,
				event: "PREPARE",
				now: start - 1,
				previous: initialPaperAbcPilot(),
			}).code,
		).toBe("INVALID_CONFIG");
		for (const other of [
			null,
			ABC_CONTINUOUS,
			ABC_PILOT,
			{},
			...[
				{ runId: ABC_EXPERIMENT_LOCAL_ID },
				{ books: ABC_PILOT.books },
				{ namespace: ABC_PILOT.namespace },
				{ mode: "LIVE" },
				{ version: "P1.9-v1" },
				{ extra: true },
				{ products: calendar.products.toReversed() },
				{ broker: { ...calendar.broker, extra: true } },
				{ count: 2017 },
				{ startAt: start + interval },
				{ endAt: end - 1 },
			].map((change) => ({ ...calendar, ...change })),
		])
			expect(validExperimentManifest(other)).toBe(false);
	});
	it("ne touche aucun échauffement réservé ni la collecte du 22 janvier", () => {
		for (const reserved of [BREAKOUT_HOLDOUT, ABC_HOLDOUT, ABC_CONTINUOUS]) {
			expect(
				calendar.archiveStart >= reserved.endAt ||
					calendar.endAt <= reserved.archiveStart,
			).toBe(true);
			expect(
				validExperimentManifest({
					...calendar,
					archiveStart: reserved.endAt - 1,
				}),
			).toBe(false);
			expect(
				validExperimentManifest({
					...calendar,
					endAt: reserved.archiveStart + 1,
				}),
			).toBe(false);
		}
		expect(calendar.firstClose + 60_000).toBeGreaterThan(
			Date.UTC(2027, 0, 22, 15, 55),
		);
	});
	it("prépare puis décode les 2 016 grilles, y compris les sept minuits, dans l’ordre et avec raccord", () => {
		let previous: ContinuousBatch | null = null;
		for (let cursor = 0; cursor < 2016; cursor++) {
			const close = start + (cursor + 1) * interval;
			expect(requests(cursor)).toEqual(
				["BTC", "ETH", "SOL", "XRP"].map((coin) => ({
					type: "candleSnapshot",
					req: {
						coin,
						interval: "5m",
						startTime: close - (cursor ? 2 : 201) * interval,
						endTime: close - 1,
					},
				})),
			);
			const batch = ready(
				decode({
					cursor,
					previous,
					responses: snapshots(cursor),
					now: close + 60_000,
				}),
			);
			expect(batch.close).toBe(close);
			expect(validateExperimentBatch(batch, close, previous)).toBe(
				"BATCH_READY",
			);
			expect(validateContinuousBatch(batch, close)).toBe("INVALID_GRID");
			if ((cursor + 1) % 288 === 0)
				expect(batch.close).toBe(Date.UTC(2027, 0, 23 + (cursor + 1) / 288));
			previous = batch;
		}
		expect(previous?.close).toBe(end);
		for (const cursor of [-1, 0.1, NaN, Infinity, 2016, 2017]) {
			expect(requests(cursor)).toBeNull();
			expect(decode({ cursor, previous, responses: [], now: end })).toBe(
				"INVALID_GRID",
			);
		}
	});
	it("ne décale aucune date entre janvier et février", () => {
		const now = ABC_PILOT.firstClose + 60_000;
		const input = { cursor: 0, previous: null, now, responses: snapshots(0) };
		expect(decodePaperAbcPilotMarket(input)).toBe("INVALID_GRID");
		const feb = { ...input, responses: snapshots(0, ABC_PILOT.startAt) };
		expect(decode(feb)).toBe("INVALID_GRID");
		const pilot = ready(decodePaperAbcPilotMarket(feb));
		expect(validateExperimentBatch(pilot, pilot.close)).toBe("INVALID_GRID");
		expect(paperAbcPilotRequests(0)?.[0]?.req.startTime).toBe(
			ABC_PILOT.archiveStart,
		);
		expect(decode({ ...input, now: calendar.firstClose - 1 })).toBe(
			"INVALID_GRID",
		);
	});
	it("refuse une grille incomplète, une empreinte modifiée ou un raccord révisé même si un autre actif manque", () => {
		const now = start + 2 * interval + 60_000;
		const previous = ready(
			decode({ cursor: 0, previous: null, now, responses: snapshots(0) }),
		);
		const input = { cursor: 1, previous, now, responses: snapshots(1) };
		expect(decode({ ...input, previous: null })).toBe("INVALID_GRID");
		expect(
			decode({ ...input, previous: { ...previous, fingerprint: "incorrect" } }),
		).toBe("INVALID_GRID");
		const valid = ready(decode(input));
		expect(
			validateExperimentBatch({ ...valid, fingerprint: "" }, valid.close),
		).toBe("INVALID_GRID");
		const revised = continuousBatch(
			valid.series.map((row) => ({
				...row,
				candles: row.candles.map((bar) => ({ ...bar, volume: 0 })),
			})),
		);
		expect(validateExperimentBatch(revised, valid.close, previous)).toBe(
			"INVALID_GRID",
		);
		input.responses[0]!.pop();
		expect(decode(input)).toBe("SOURCE_UNAVAILABLE");
		input.responses[1]![0]!.v = "9";
		expect(decode(input)).toBe("INVALID_GRID");
		const absent = snapshots(1);
		absent[2]!.shift();
		expect(decode({ ...input, responses: absent })).toBe("INVALID_GRID");
	});
});
