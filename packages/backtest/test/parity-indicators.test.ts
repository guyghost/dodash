import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Candle } from "@dodash/domain";
import {
	computeIndicators,
	DEFAULT_INDICATOR_CONFIG,
	type IndicatorConfig,
	requiredIndicatorCandles,
} from "@dodash/indicators-prolog";
import { describe, expect, it } from "vitest";
import { rollingIndicators } from "../scripts/parity-indicators.js";

const config: IndicatorConfig = {
	...DEFAULT_INDICATOR_CONFIG,
	emaFastPeriod: 9,
	emaSlowPeriod: 21,
	rsiMode: "WILDER",
	adxWarmupMultiplier: 2,
};
const archive = new URL(
	"../../../docs/analysis/evidence-paper-optimization-2026-12-15/candles-5m.json",
	import.meta.url,
);
const { products }: { products: Record<string, Candle[]> } = JSON.parse(
	readFileSync(archive, "utf8"),
);
const required = requiredIndicatorCandles(config);

function compare(actual: unknown, expected: unknown) {
	if (typeof expected === "number") {
		expect(typeof actual).toBe("number");
		expect(Math.abs((actual as number) - expected)).toBeLessThanOrEqual(1e-9);
	} else if (expected !== null && typeof expected === "object") {
		const fields = actual as Record<string, unknown>;
		expect(Object.keys(fields).sort()).toEqual(Object.keys(expected).sort());
		for (const [key, value] of Object.entries(expected))
			compare(fields[key], value);
	} else expect(actual).toBe(expected);
}

it("PA1 : refuse toute autre configuration et toute valeur non numérique avant SWI", () => {
	expect(() => rollingIndicators([], DEFAULT_INDICATOR_CONFIG)).toThrow(
		"INVALID_CONFIG",
	);
	const candle = products["BTC-USD"]![0]!;
	expect(() =>
		rollingIndicators(
			[{ ...candle, close: "halt." as unknown as number }],
			config,
		),
	).toThrow("INVALID_CANDLES");
	expect(rollingIndicators([], config)).toEqual([]);
	expect(rollingIndicators([candle], config)).toEqual([null]);
});

function hasSwi() {
	try {
		execFileSync("swipl", ["--version"]);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

describe.skipIf(!hasSwi())("PA1 : SWI contre Tau, A0_5M_LIVE", () => {
	it.each(Object.keys(products))(
		"%s : amorçage, plafond, décalage et dernière clôture",
		async (product) => {
			const candles = products[product]!.slice(-201);
			const values = rollingIndicators(candles, config);
			expect(values.slice(0, required - 1)).toEqual(
				Array(required - 1).fill(null),
			);
			for (const n of [required, 100, 200, 201]) {
				const reference = await computeIndicators(
					candles.slice(Math.max(0, n - 200), n),
					config,
				);
				if (!reference.ok) throw new Error(reference.error.code);
				compare(values[n - 1], reference.value);
			}
		},
		30_000,
	);

	it("préserve les null sans volume et ignore les bougies futures", async () => {
		const candles = products["BTC-USD"]!.slice(0, required).map((candle) => ({
			...candle,
			volume: 0,
		}));
		const reference = await computeIndicators(candles, config);
		if (!reference.ok) throw new Error(reference.error.code);
		const values = rollingIndicators(
			[...candles, products["BTC-USD"]![required]!],
			config,
		);
		compare(values[required - 1], reference.value);
		expect(values[required]?.relativeVolume).toBeNull();
		expect(values[required]?.ohlcvVwap).toBeTypeOf("number");
	});
});
