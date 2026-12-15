export interface PaperPositionProtection {
	readonly side: "LONG" | "SHORT";
	readonly averagePrice: number;
	readonly enteredAt: number | null;
	readonly extremePrice: number;
	readonly stopLossPrice: number;
	readonly takeProfitPrice: number;
}

export interface PaperPositionProtectionOptions {
	readonly multiMinuteMinTimeframeMs: number;
	readonly trailActivateBpsOneMinute: number;
	readonly trailActivateBpsMultiMinute: number;
	readonly trailTier2GainBpsMultiMinute: number;
	readonly trailMinLockBpsOneMinute: number;
	readonly trailMinLockBpsTier1MultiMinute: number;
	readonly trailMinLockBpsTier2MultiMinute: number;
	readonly trailAtrMultOneMinute: number;
	readonly trailPctOneMinute: number;
	readonly trailAtrMultTier1MultiMinute: number;
	readonly trailPctTier1MultiMinute: number;
	readonly trailAtrMultTier2MultiMinute: number;
	readonly trailPctTier2MultiMinute: number;
	readonly staleMaxPeakGainBps: number;
	readonly staleStage1Bars: number;
	readonly staleStage1DecayFactor: number;
	readonly staleStage2Bars: number;
	readonly staleStage2DecayFactor: number;
	readonly atrAdaptiveTrailing: boolean;
	readonly trailActivateAtrMultiple: number;
	readonly trailTier2AtrMultiple: number;
	readonly trailMinLockAtrMultipleTier1: number;
	readonly trailMinLockAtrMultipleTier2: number;
	readonly staleMaxPeakAtrMultiple: number;
}

export const DEFAULT_PAPER_POSITION_PROTECTION_OPTIONS: PaperPositionProtectionOptions =
	Object.freeze({
		multiMinuteMinTimeframeMs: 300_000,
		trailActivateBpsOneMinute: 75,
		trailActivateBpsMultiMinute: 60,
		trailTier2GainBpsMultiMinute: 90,
		trailMinLockBpsOneMinute: 10,
		trailMinLockBpsTier1MultiMinute: 22,
		trailMinLockBpsTier2MultiMinute: 55,
		trailAtrMultOneMinute: 1.5,
		trailPctOneMinute: 0.004,
		trailAtrMultTier1MultiMinute: 1.25,
		trailPctTier1MultiMinute: 0.0032,
		trailAtrMultTier2MultiMinute: 1.0,
		trailPctTier2MultiMinute: 0.0025,
		staleMaxPeakGainBps: 38,
		staleStage1Bars: 16,
		staleStage1DecayFactor: 0.7,
		staleStage2Bars: 24,
		staleStage2DecayFactor: 0.45,
		atrAdaptiveTrailing: false,
		trailActivateAtrMultiple: 1.8,
		trailTier2AtrMultiple: 2.7,
		trailMinLockAtrMultipleTier1: 0.5,
		trailMinLockAtrMultipleTier2: 1.35,
		staleMaxPeakAtrMultiple: 1.1,
	});

export interface PaperPositionProtectionInput {
	readonly positionQuantity: number;
	readonly averagePrice: number;
	readonly enteredAt: number | null;
	readonly candles: readonly {
		readonly start: number;
		readonly high: number;
		readonly low: number;
		readonly close: number;
	}[];
	readonly timeframeMs?: number;
	readonly atr?: number;
	readonly risk: {
		readonly stopLossBps: number;
		readonly takeProfitBps: number;
		readonly atrStopLossMultiple?: number;
		readonly atrTakeProfitMultiple?: number;
	};
	readonly options?: Partial<PaperPositionProtectionOptions>;
}

export const normalizePaperPositionProtection = (
	value: unknown,
): PaperPositionProtection | null => {
	if (typeof value !== "object" || value === null) return null;
	const candidate = value as Partial<PaperPositionProtection>;
	if (
		(candidate.side !== "LONG" && candidate.side !== "SHORT") ||
		typeof candidate.averagePrice !== "number" ||
		!Number.isFinite(candidate.averagePrice) ||
		candidate.averagePrice <= 0 ||
		!(
			candidate.enteredAt === null ||
			(Number.isSafeInteger(candidate.enteredAt) &&
				Number(candidate.enteredAt) >= 0)
		) ||
		typeof candidate.extremePrice !== "number" ||
		!Number.isFinite(candidate.extremePrice) ||
		candidate.extremePrice <= 0 ||
		typeof candidate.stopLossPrice !== "number" ||
		!Number.isFinite(candidate.stopLossPrice) ||
		candidate.stopLossPrice <= 0 ||
		typeof candidate.takeProfitPrice !== "number" ||
		!Number.isFinite(candidate.takeProfitPrice) ||
		candidate.takeProfitPrice <= 0
	)
		return null;
	if (
		(candidate.side === "LONG" &&
			(candidate.extremePrice < candidate.averagePrice ||
				candidate.takeProfitPrice <= candidate.averagePrice)) ||
		(candidate.side === "SHORT" &&
			(candidate.extremePrice > candidate.averagePrice ||
				candidate.takeProfitPrice >= candidate.averagePrice))
	)
		return null;
	return Object.freeze({
		side: candidate.side,
		averagePrice: candidate.averagePrice,
		enteredAt: candidate.enteredAt as number | null,
		extremePrice: candidate.extremePrice,
		stopLossPrice: candidate.stopLossPrice,
		takeProfitPrice: candidate.takeProfitPrice,
	});
};

export const resolvePaperPositionProtection = (
	previous: PaperPositionProtection | null,
	input: PaperPositionProtectionInput,
): PaperPositionProtection | null => {
	const last = input.candles.at(-1);
	if (
		!Number.isFinite(input.positionQuantity) ||
		input.positionQuantity === 0 ||
		!Number.isFinite(input.averagePrice) ||
		input.averagePrice <= 0 ||
		last === undefined
	)
		return null;
	const side = input.positionQuantity > 0 ? "LONG" : "SHORT";
	const normalized = normalizePaperPositionProtection(previous);
	const carried =
		normalized?.side === side &&
		normalized.averagePrice === input.averagePrice &&
		normalized.enteredAt === input.enteredAt
			? normalized
			: null;
	const inferredDuration =
		input.candles.length >= 2
			? Math.max(0, input.candles[1]!.start - input.candles[0]!.start)
			: 0;
	const duration =
		input.timeframeMs !== undefined &&
		Number.isFinite(input.timeframeMs) &&
		input.timeframeMs > 0
			? input.timeframeMs
			: inferredDuration;
	const candles =
		input.enteredAt === null
			? []
			: input.candles.filter((candle) =>
					duration > 0
						? candle.start + duration > input.enteredAt!
						: candle.start >= input.enteredAt!,
				);
	const useAtr =
		input.atr !== undefined &&
		Number.isFinite(input.atr) &&
		input.atr > 0 &&
		input.risk.atrStopLossMultiple !== undefined &&
		input.risk.atrTakeProfitMultiple !== undefined;
	const atr = useAtr ? input.atr! : 0;
	const rawStopDistance = Math.max(
		(input.averagePrice * input.risk.stopLossBps) / 10_000,
		atr * (input.risk.atrStopLossMultiple ?? 0),
	);
	const rawTakeDistance = Math.max(
		(input.averagePrice * input.risk.takeProfitBps) / 10_000,
		atr * (input.risk.atrTakeProfitMultiple ?? 0),
	);
	// Clamp distances that subtract from averagePrice so stopLossPrice (LONG)
	// and takeProfitPrice (SHORT) always remain strictly positive (> 0),
	// even when takeProfitBps >= 10_000 or ATR is very large.
	const maxSubtractDistance = input.averagePrice * 0.9999;
	const stopDistance =
		side === "LONG"
			? Math.min(rawStopDistance, maxSubtractDistance)
			: rawStopDistance;
	const takeDistance =
		side === "SHORT"
			? Math.min(rawTakeDistance, maxSubtractDistance)
			: rawTakeDistance;
	const extremePrice =
		side === "LONG"
			? Math.max(
					input.averagePrice,
					last.close,
					carried?.extremePrice ?? input.averagePrice,
					...candles.map((candle) => candle.high),
				)
			: Math.min(
					input.averagePrice,
					last.close,
					carried?.extremePrice ?? input.averagePrice,
					...candles.map((candle) => candle.low),
				);
	const opts: PaperPositionProtectionOptions =
		input.options === undefined
			? DEFAULT_PAPER_POSITION_PROTECTION_OPTIONS
			: { ...DEFAULT_PAPER_POSITION_PROTECTION_OPTIONS, ...input.options };
	const peakGainBps =
		(Math.abs(extremePrice - input.averagePrice) / input.averagePrice) * 10_000;
	const isMultiMinute = duration >= opts.multiMinuteMinTimeframeMs;
	const validAtr =
		input.atr !== undefined && Number.isFinite(input.atr) && input.atr > 0
			? input.atr
			: 0;
	const atrBps =
		isMultiMinute && opts.atrAdaptiveTrailing && validAtr > 0
			? (validAtr / input.averagePrice) * 10_000
			: 0;
	const effectiveTrailActivateMulti =
		atrBps > 0
			? Math.max(
					opts.trailActivateBpsMultiMinute,
					opts.trailActivateAtrMultiple * atrBps,
				)
			: opts.trailActivateBpsMultiMinute;
	const effectiveTier2GainMulti =
		atrBps > 0
			? Math.max(
					opts.trailTier2GainBpsMultiMinute,
					opts.trailTier2AtrMultiple * atrBps,
				)
			: opts.trailTier2GainBpsMultiMinute;
	const effectiveMinLockTier1Multi =
		atrBps > 0
			? Math.max(
					opts.trailMinLockBpsTier1MultiMinute,
					opts.trailMinLockAtrMultipleTier1 * atrBps,
				)
			: opts.trailMinLockBpsTier1MultiMinute;
	const effectiveMinLockTier2Multi =
		atrBps > 0
			? Math.max(
					opts.trailMinLockBpsTier2MultiMinute,
					opts.trailMinLockAtrMultipleTier2 * atrBps,
				)
			: opts.trailMinLockBpsTier2MultiMinute;
	const effectiveStaleMaxPeakBps =
		atrBps > 0
			? Math.max(
					opts.staleMaxPeakGainBps,
					opts.staleMaxPeakAtrMultiple * atrBps,
				)
			: opts.staleMaxPeakGainBps;
	const trailActivateBps = isMultiMinute
		? effectiveTrailActivateMulti
		: opts.trailActivateBpsOneMinute;
	const trailMinLockBps = isMultiMinute
		? peakGainBps >= effectiveTier2GainMulti
			? effectiveMinLockTier2Multi
			: effectiveMinLockTier1Multi
		: opts.trailMinLockBpsOneMinute;
	const trailingDistance = isMultiMinute
		? peakGainBps >= effectiveTier2GainMulti
			? Math.max(
					atr * opts.trailAtrMultTier2MultiMinute,
					extremePrice * opts.trailPctTier2MultiMinute,
				)
			: Math.max(
					atr * opts.trailAtrMultTier1MultiMinute,
					extremePrice * opts.trailPctTier1MultiMinute,
				)
		: Math.max(
				atr * opts.trailAtrMultOneMinute,
				extremePrice * opts.trailPctOneMinute,
			);
	const baseStop =
		side === "LONG"
			? input.averagePrice - stopDistance
			: input.averagePrice + stopDistance;
	let anchoredStop = carried?.stopLossPrice ?? baseStop;
	if (isMultiMinute && peakGainBps < effectiveStaleMaxPeakBps) {
		const barsHeld = candles.length;
		const decayFactor =
			barsHeld >= opts.staleStage2Bars
				? opts.staleStage2DecayFactor
				: barsHeld >= opts.staleStage1Bars
					? opts.staleStage1DecayFactor
					: 1;
		if (decayFactor < 1) {
			const decayedStop =
				side === "LONG"
					? input.averagePrice - stopDistance * decayFactor
					: input.averagePrice + stopDistance * decayFactor;
			anchoredStop =
				side === "LONG"
					? Math.max(anchoredStop, decayedStop)
					: Math.min(anchoredStop, decayedStop);
		}
	}
	const trailingStop =
		peakGainBps < trailActivateBps
			? anchoredStop
			: side === "LONG"
				? Math.max(
						input.averagePrice * (1 + trailMinLockBps / 10_000),
						extremePrice - trailingDistance,
					)
				: Math.min(
						input.averagePrice * (1 - trailMinLockBps / 10_000),
						extremePrice + trailingDistance,
					);
	return normalizePaperPositionProtection({
		side,
		averagePrice: input.averagePrice,
		enteredAt: input.enteredAt,
		extremePrice,
		stopLossPrice:
			peakGainBps < trailActivateBps
				? anchoredStop
				: side === "LONG"
					? Math.max(anchoredStop, trailingStop)
					: Math.min(anchoredStop, trailingStop),
		takeProfitPrice:
			carried?.takeProfitPrice ??
			(side === "LONG"
				? input.averagePrice + takeDistance
				: input.averagePrice - takeDistance),
	});
};
