/**
 * Annualisation du ratio de Sharpe par campagne (models/backtest-annualization.md).
 *
 * Pure et sans I/O : conserve `LEGACY_252` inchangé pour les rapports v2 et
 * fournit une projection calendaire explicite `CALENDAR_365` sans interpolation.
 */

export const CALENDAR_365_MS = 365 * 86_400_000;
const LEGACY_252_PERIODS = 252;

export type SharpeConvention =
	| { readonly kind: "LEGACY_252" }
	| { readonly kind: "CALENDAR_365"; readonly intervalMs: number };

export type SharpeErrorCode =
	| "INVALID_INTERVAL"
	| "INVALID_EQUITY_SERIES"
	| "INSUFFICIENT_RETURNS"
	| "ZERO_VARIANCE";

export interface SharpeEquityPoint {
	readonly at: number;
	readonly equity: number;
}

export type SharpeProjection =
	| {
			readonly ok: true;
			readonly convention: SharpeConvention;
			readonly sharpe: number;
			readonly periodsPerYear: number;
			readonly observations: number;
	  }
	| {
			readonly ok: false;
			readonly convention: SharpeConvention;
			readonly code: SharpeErrorCode;
	  };

export type SharpeComparisonResult =
	| { readonly ok: true; readonly delta: number }
	| {
			readonly ok: false;
			readonly code: "INCOMPATIBLE_CONVENTIONS" | "SHARPE_UNAVAILABLE";
	  };

const freezeConvention = (convention: SharpeConvention): SharpeConvention =>
	convention.kind === "LEGACY_252"
		? Object.freeze({ kind: "LEGACY_252" as const })
		: Object.freeze({
				kind: "CALENDAR_365" as const,
				intervalMs: convention.intervalMs,
			});

const failProjection = (
	convention: SharpeConvention,
	code: SharpeErrorCode,
): SharpeProjection => Object.freeze({ ok: false, convention, code });

export const sharpeConventionsEqual = (
	left: SharpeConvention,
	right: SharpeConvention,
): boolean =>
	left.kind === right.kind &&
	(left.kind === "LEGACY_252" ||
		(right.kind === "CALENDAR_365" && left.intervalMs === right.intervalMs));

export const projectSharpe = (
	curve: readonly SharpeEquityPoint[],
	convention: SharpeConvention,
): SharpeProjection => {
	const frozenConvention = freezeConvention(convention);
	let periodsPerYear: number;

	if (frozenConvention.kind === "CALENDAR_365") {
		if (
			!Number.isSafeInteger(frozenConvention.intervalMs) ||
			frozenConvention.intervalMs <= 0
		) {
			return failProjection(frozenConvention, "INVALID_INTERVAL");
		}
		periodsPerYear = CALENDAR_365_MS / frozenConvention.intervalMs;
		if (!Number.isFinite(periodsPerYear) || periodsPerYear <= 0) {
			return failProjection(frozenConvention, "INVALID_INTERVAL");
		}
	} else if (frozenConvention.kind === "LEGACY_252") {
		periodsPerYear = LEGACY_252_PERIODS;
	} else {
		return failProjection(frozenConvention, "INVALID_INTERVAL");
	}

	if (!Array.isArray(curve)) {
		return failProjection(frozenConvention, "INVALID_EQUITY_SERIES");
	}

	for (let index = 0; index < curve.length; index += 1) {
		const point = curve[index];
		if (
			point === undefined ||
			!Number.isSafeInteger(point.at) ||
			point.at < 0 ||
			!Number.isFinite(point.equity) ||
			point.equity <= 0
		) {
			return failProjection(frozenConvention, "INVALID_EQUITY_SERIES");
		}
		if (index > 0) {
			const previous = curve[index - 1]!;
			const validStep =
				frozenConvention.kind === "CALENDAR_365"
					? point.at - previous.at === frozenConvention.intervalMs
					: point.at > previous.at;
			if (!validStep) {
				return failProjection(frozenConvention, "INVALID_EQUITY_SERIES");
			}
		}
	}

	if (curve.length < 3) {
		return failProjection(frozenConvention, "INSUFFICIENT_RETURNS");
	}

	const returns: number[] = [];
	for (let index = 1; index < curve.length; index += 1) {
		const previous = curve[index - 1]!.equity;
		const current = curve[index]!.equity;
		const simpleReturn = current / previous - 1;
		if (!Number.isFinite(simpleReturn)) {
			return failProjection(frozenConvention, "INVALID_EQUITY_SERIES");
		}
		returns.push(simpleReturn);
	}

	const mean =
		returns.reduce((sum, value) => sum + value, 0) / returns.length;
	const variance =
		returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
		(returns.length - 1);
	if (!Number.isFinite(mean) || !Number.isFinite(variance) || variance <= 0) {
		return failProjection(frozenConvention, "ZERO_VARIANCE");
	}

	const sharpe = (mean / Math.sqrt(variance)) * Math.sqrt(periodsPerYear);
	if (!Number.isFinite(sharpe)) {
		return failProjection(frozenConvention, "ZERO_VARIANCE");
	}

	return Object.freeze({
		ok: true,
		convention: frozenConvention,
		sharpe,
		periodsPerYear,
		observations: returns.length,
	});
};

export const compareSharpeProjections = (
	left: SharpeProjection,
	right: SharpeProjection,
): SharpeComparisonResult => {
	if (!sharpeConventionsEqual(left.convention, right.convention)) {
		return Object.freeze({
			ok: false,
			code: "INCOMPATIBLE_CONVENTIONS" as const,
		});
	}
	if (!left.ok || !right.ok) {
		return Object.freeze({
			ok: false,
			code: "SHARPE_UNAVAILABLE" as const,
		});
	}
	const delta = left.sharpe - right.sharpe;
	if (!Number.isFinite(delta)) {
		return Object.freeze({
			ok: false,
			code: "SHARPE_UNAVAILABLE" as const,
		});
	}
	return Object.freeze({ ok: true, delta });
};
