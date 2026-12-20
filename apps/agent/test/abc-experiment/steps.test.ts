import { spawnSync } from "node:child_process";
import {
	ABC_EXPERIMENT,
	ABC_EXPERIMENT_LOCAL_ID,
	type ContinuousBatch,
	type ContinuousStages,
	continuousBatch,
	decodeExperimentMarket,
	type ExperimentSnapshot,
} from "@dodash/models";
import { expect, it, vi } from "vitest";
import type { PaperAbcBook } from "../../../../packages/backtest/scripts/abc-book.js";
import {
	createExperimentReference,
	experimentBatch,
	experimentReplies,
} from "./fixture.js";
import { stageExperiment } from "./steps.js";

const { count, intervalMs, firstClose, products } = ABC_EXPERIMENT;
const noSwi =
	(spawnSync("swipl", ["--version"]).error as NodeJS.ErrnoException | undefined)
		?.code === "ENOENT";
function initial(): ExperimentSnapshot {
	return {
		runId: ABC_EXPERIMENT_LOCAL_ID,
		control: { cursor: 0, state: "waiting", stopped: false },
		books: {
			A: { arm: "A", revision: 0 },
			B: { arm: "B", revision: 0 },
			C: { arm: "C", revision: 0 },
		},
		last: null,
	};
}
function advance(
	last: ContinuousBatch,
	{ A, B, C }: ContinuousStages,
): ExperimentSnapshot {
	return {
		runId: ABC_EXPERIMENT_LOCAL_ID,
		control: { cursor: A.revision, state: "waiting", stopped: false },
		last,
		books: { A: A.next, B: B.next, C: C.next },
	};
}

it("V1: every injected connector and timestamp decodes on the native January calendar", () => {
	let previous: ContinuousBatch | null = null;
	for (let cursor = 0; cursor < count; cursor++) {
		const batch = experimentBatch(cursor);
		const decoded = decodeExperimentMarket({
			cursor,
			previous,
			responses: experimentReplies(cursor),
			now: firstClose + cursor * intervalMs + 60000,
		});
		expect(decoded).toEqual(batch);
		previous = batch;
	}
	expect(previous?.close).toBe(Date.UTC(2027, 0, 30));
	expect(experimentBatch(0).series[0]!.candles[0]!.start).toBe(
		Date.UTC(2027, 0, 22, 7, 20),
	);
	for (const invalid of [-1, 0.5, count])
		expect(() => experimentBatch(invalid)).toThrow("INVALID_GRID");
});

it("V2: refuses a non-local identity, stopped state, bad book or invalid grid before requesting indicators", async () => {
	const batch = experimentBatch(0),
		snapshot = initial();
	const reference = vi.fn(() => ({}));
	await expect(
		stageExperiment(
			{ ...snapshot, runId: ABC_EXPERIMENT.runId },
			batch,
			reference,
		),
	).rejects.toThrow();
	await expect(
		stageExperiment(
			{ ...snapshot, control: { ...snapshot.control, stopped: true } },
			batch,
			reference,
		),
	).rejects.toThrow();
	await expect(
		stageExperiment(
			{ ...snapshot, books: { ...snapshot.books, B: snapshot.books.A } },
			batch,
			reference,
		),
	).rejects.toThrow();
	await expect(
		stageExperiment(snapshot, experimentBatch(1), reference),
	).rejects.toThrow();
	expect(reference).not.toHaveBeenCalled();
});

it("V2: real Tau calculates one shared January warmup, then restores and settles all five passive entries", async () => {
	let snapshot = initial();
	const reference = noSwi ? undefined : await createExperimentReference(2);
	for (const cursor of [0, 1]) {
		const batch = experimentBatch(cursor);
		const before = structuredClone(snapshot);
		const stages = await stageExperiment(snapshot, batch);
		expect(snapshot).toEqual(before);
		if (reference)
			expect(await stageExperiment(snapshot, batch, reference)).toEqual(stages);
		for (const [arm, stage] of Object.entries(stages)) {
			expect(stage).toMatchObject({
				arm,
				runId: ABC_EXPERIMENT_LOCAL_ID,
				close: batch.close,
				previousRevision: cursor,
				revision: cursor + 1,
				fingerprint: batch.fingerprint,
			});
			expect(stage.decisions.map((d) => d.productId)).toEqual(products);
			expect(stage.operations).toHaveLength(arm === "A" ? 3 : 1);
			for (const op of stage.operations)
				expect(op.payload).toMatchObject({
					kind: cursor ? "SETTLEMENT" : "ADMISSION",
				});
		}
		snapshot = JSON.parse(JSON.stringify(advance(batch, stages)));
	}
}, 90000);

it.skipIf(noSwi)(
	"V2/V3: rolling SWI is sliced once per close and carries an open position and a pending order over UTC midnight",
	async () => {
		const boundary = 288;
		const reference = await createExperimentReference(boundary + 1);
		let calls = 0;
		let snapshot = initial();
		for (let cursor = 0; cursor <= boundary; cursor++) {
			const batch = experimentBatch(cursor);
			const stages = await stageExperiment(snapshot, batch, (b, s) => {
				calls++;
				return reference(b, s);
			});
			if (cursor === 0) {
				const next = experimentBatch(1);
				const revised = structuredClone(next.series);
				const row = revised[0]!.candles[0]!;
				Object.assign(row, { volume: row.volume + 1 });
				await expect(
					stageExperiment(
						advance(batch, stages),
						continuousBatch(revised),
						reference,
					),
				).rejects.toThrow("INVALID_GRID");
			}
			if (cursor === boundary - 1) {
				const a = stages.A.next as PaperAbcBook;
				expect(batch.close).toBe(Date.UTC(2027, 0, 24));
				expect(a.pockets["ETH-USD"]!.portfolio.positionQuantity).toBeLessThan(
					0,
				);
				for (const stage of Object.values(stages))
					expect(
						(stage.next as PaperAbcBook).pockets["SOL-USD"]!.pending,
					).not.toBeNull();
			}
			if (cursor === boundary) {
				for (const stage of Object.values(stages))
					expect(
						(stage.next as PaperAbcBook).pockets["SOL-USD"]!.portfolio
							.positionQuantity,
					).toBeGreaterThan(0);
			}
			snapshot = advance(batch, stages);
		}
		expect(calls).toBe(boundary + 1);
	},
	60000,
);
