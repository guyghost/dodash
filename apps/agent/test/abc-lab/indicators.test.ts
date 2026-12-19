import { spawnSync } from "node:child_process";
import { validateMarketDataIntegrity } from "@dodash/domain";
import { expect, it } from "vitest";
import { abcConfig } from "../../../../packages/backtest/scripts/parity-config.js";
import { rollingIndicators } from "../../../../packages/backtest/scripts/parity-indicators.js";
import {
	matchesSyntheticReference,
	syntheticBatch,
	syntheticCandles,
	syntheticReference,
} from "./indicators.js";

it.each([0, 1, 2])(
	"V4: causal Worker batch %i matches all SWI fields and identities exactly",
	async (index) => {
		const batch = await syntheticBatch(index);
		expect(Object.keys(batch.closedBatch)).toEqual(abcConfig.products);
		expect(batch.closedBatch).toEqual(syntheticCandles(index));
		for (const product of abcConfig.products) {
			const rows = batch.closedBatch[product]!;
			expect(rows).toHaveLength(index === 0 ? 201 : 1);
			expect(rows.at(-1)!.start).toBe(Date.UTC(2027, 1, 2, 0, 5 * index));
			expect(batch.indicators[product]!.length).toBe(rows.length);
			if (index === 0)
				expect(batch.indicators[product]!.slice(0, 199)).toStrictEqual(
					Array(199).fill(null),
				);
		}
		expect(batch).toStrictEqual(syntheticReference(index));
		expect(matchesSyntheticReference(index, batch)).toBe(true);
		const last = batch.indicators["BTC-USD"]!.at(-1)!;
		batch.indicators["BTC-USD"] = [
			...batch.indicators["BTC-USD"]!.slice(0, -1),
			{ ...last, rsi: last.rsi + 1e-12 },
		];
		expect(matchesSyntheticReference(index, batch)).toBe(false);
	},
	30_000,
);

it("V4: non-finite outputs cannot masquerade as SWI null fields", () => {
	const batch = syntheticReference(1);
	batch.indicators["BTC-USD"] = [
		{ ...batch.indicators["BTC-USD"]![0]!, tradeVwap: NaN },
	];
	expect(matchesSyntheticReference(1, batch)).toBe(false);
});

it("V4: rejects unapproved synthetic indices", async () => {
	for (const index of [-1, 0.5, 3, NaN])
		await expect(syntheticBatch(index)).rejects.toThrow("INVALID_BATCH");
});

const swi = spawnSync("swipl", ["--version"]);
it
	.skipIf((swi.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
	.each(abcConfig.products)(
	"V4: %s checked-in reference matches a fresh SWI replay",
	(product) => {
		const batches = [0, 1, 2].map(syntheticReference);
		const rows = batches.flatMap((batch) => batch.closedBatch[product]!);
		expect(
			validateMarketDataIntegrity(rows, abcConfig.intervalMs, null).ok,
		).toBe(true);
		const expected = rollingIndicators(rows, abcConfig.indicators).slice(199);
		expect(
			batches.flatMap((batch) => batch.indicators[product]!).slice(199),
		).toStrictEqual(expected);
	},
);
