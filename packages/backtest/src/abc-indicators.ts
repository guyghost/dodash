import type { IndicatorConfig } from "@dodash/indicators-prolog";

export const indicators: IndicatorConfig = Object.freeze({
	rsiPeriod: 14,
	emaFastPeriod: 9,
	emaSlowPeriod: 21,
	atrPeriod: 14,
	historicalVolatilityPeriod: 20,
	momentumPeriod: 10,
	returnPeriods: Object.freeze([1, 5, 20]),
	vwapPeriod: 20,
	relativeVolumePeriod: 20,
	volumeSpikeThreshold: 2,
	volumeTrendPeriod: 20,
	trendStrengthPeriod: 14,
	rsiMode: "WILDER",
	adxWarmupMultiplier: 2,
});
