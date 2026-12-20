import type { PaperPolicyCandle } from "./paper-signal-policy.js";

type Input = Readonly<{
	side: string;
	entryAt: number;
	stop: number;
	bar: PaperPolicyCandle;
}>;
type Code =
	| "INVALID_SIDE"
	| "INVALID_TIME"
	| "LATE_ENTRY"
	| "INVALID_PRICE"
	| "INVALID_OHLC"
	| "INVALID_RESULT";
const invalid = (code: Code) => ({ kind: "INVALID", code }) as const;
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
const price = (n: number) => Number.isFinite(n) && n > 0;

/** Sensibilité historique sur une sortie figée. L’extrême n’est pas un prix observable au déclenchement. */
export function resolvePaperStopOvershoot(input: Input) {
	if (input?.side !== "LONG" && input?.side !== "SHORT")
		return invalid("INVALID_SIDE");
	const { side, entryAt, stop, bar } = input;
	if (!bar || !time(entryAt) || !time(bar.start))
		return invalid("INVALID_TIME");
	if (entryAt > bar.start) return invalid("LATE_ENTRY");
	const { open, high, low, close } = bar;
	if (![stop, open, high, low, close].every(price))
		return invalid("INVALID_PRICE");
	if (low > Math.min(open, close) || high < Math.max(open, close))
		return invalid("INVALID_OHLC");
	const long = side === "LONG";
	const touched = long ? low <= stop : high >= stop;
	const trigger = long ? Math.min(open, stop) : Math.max(open, stop);
	const direction = long ? -1 : 1;
	const ordinary = 1 + direction * 0.0002;
	const C = close * ordinary;
	const prices = {
		C,
		TRIGGER: touched ? trigger * ordinary : C,
		STRESS: touched ? trigger * (1 + direction * 0.0006) : C,
		EXTREME: touched ? (long ? low : high) * ordinary : C,
	};
	if (!Object.values(prices).every(price)) return invalid("INVALID_RESULT");
	return { kind: touched ? "TOUCHED" : "UNCHANGED", prices } as const;
}
