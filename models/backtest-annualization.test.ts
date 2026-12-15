import { describe, expect, it } from "vitest";
import {
	CALENDAR_365_MS,
	compareSharpeProjections,
	projectSharpe,
	sharpeConventionsEqual,
	type SharpeEquityPoint,
} from "./backtest-annualization.js";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const FIVE_MIN_MS = 300_000;

const buildCurve = (
	equities: readonly number[],
	intervalMs: number,
	startAt = 1_796_917_800_000,
): readonly SharpeEquityPoint[] =>
	equities.map((equity, index) => ({
		at: startAt + index * intervalMs,
		equity,
	}));

describe("backtest-annualization (INV-SA1..INV-SA5)", () => {
	it("INV-SA2 & INV-SA4 : vérifie 365, 8 760 et 105 120 périodes par an", () => {
		const equities = [10_000, 10_020, 10_010, 10_050, 10_045];
		const legacy = projectSharpe(buildCurve(equities, FIVE_MIN_MS), {
			kind: "LEGACY_252",
		});
		const fiveMin = projectSharpe(buildCurve(equities, FIVE_MIN_MS), {
			kind: "CALENDAR_365",
			intervalMs: FIVE_MIN_MS,
		});
		const hourly = projectSharpe(buildCurve(equities, HOUR_MS), {
			kind: "CALENDAR_365",
			intervalMs: HOUR_MS,
		});
		const daily = projectSharpe(buildCurve(equities, DAY_MS), {
			kind: "CALENDAR_365",
			intervalMs: DAY_MS,
		});

		expect(legacy).toMatchObject({ ok: true, periodsPerYear: 252, observations: 4 });
		expect(fiveMin).toMatchObject({
			ok: true,
			periodsPerYear: 105_120,
			observations: 4,
		});
		expect(hourly).toMatchObject({
			ok: true,
			periodsPerYear: 8_760,
			observations: 4,
		});
		expect(daily).toMatchObject({
			ok: true,
			periodsPerYear: 365,
			observations: 4,
		});

		if (!legacy.ok || !fiveMin.ok || !hourly.ok || !daily.ok) {
			throw new Error("expected valid projections");
		}
		expect(CALENDAR_365_MS / FIVE_MIN_MS).toBe(105_120);
		expect(fiveMin.sharpe / legacy.sharpe).toBeCloseTo(
			Math.sqrt(105_120 / 252),
			10,
		);
		expect(hourly.sharpe / daily.sharpe).toBeCloseTo(Math.sqrt(24), 10);
	});

	it("INV-SA1 & INV-SA5 : refuse la comparaison entre conventions incompatibles ou indisponibles", () => {
		const curve5m = buildCurve([10_000, 10_010, 10_005, 10_020], FIVE_MIN_MS);
		const curve1h = buildCurve([10_000, 10_010, 10_005, 10_020], HOUR_MS);

		const projLegacy = projectSharpe(curve5m, { kind: "LEGACY_252" });
		const proj5m = projectSharpe(curve5m, {
			kind: "CALENDAR_365",
			intervalMs: FIVE_MIN_MS,
		});
		const proj5mOther = projectSharpe(
			buildCurve([10_000, 10_005, 10_004, 10_010], FIVE_MIN_MS),
			{ kind: "CALENDAR_365", intervalMs: FIVE_MIN_MS },
		);
		const proj1h = projectSharpe(curve1h, {
			kind: "CALENDAR_365",
			intervalMs: HOUR_MS,
		});
		const projConst = projectSharpe(
			buildCurve([10_000, 10_000, 10_000], FIVE_MIN_MS),
			{ kind: "CALENDAR_365", intervalMs: FIVE_MIN_MS },
		);

		expect(
			sharpeConventionsEqual({ kind: "LEGACY_252" }, { kind: "LEGACY_252" }),
		).toBe(true);
		expect(
			sharpeConventionsEqual(
				{ kind: "LEGACY_252" },
				{ kind: "CALENDAR_365", intervalMs: FIVE_MIN_MS },
			),
		).toBe(false);
		expect(
			sharpeConventionsEqual(
				{ kind: "CALENDAR_365", intervalMs: FIVE_MIN_MS },
				{ kind: "CALENDAR_365", intervalMs: HOUR_MS },
			),
		).toBe(false);

		expect(compareSharpeProjections(projLegacy, proj5m)).toEqual({
			ok: false,
			code: "INCOMPATIBLE_CONVENTIONS",
		});
		expect(compareSharpeProjections(proj5m, proj1h)).toEqual({
			ok: false,
			code: "INCOMPATIBLE_CONVENTIONS",
		});
		expect(compareSharpeProjections(proj5m, projConst)).toEqual({
			ok: false,
			code: "SHARPE_UNAVAILABLE",
		});

		const sameConv = compareSharpeProjections(proj5m, proj5mOther);
		expect(sameConv.ok).toBe(true);
		if (sameConv.ok && proj5m.ok && proj5mOther.ok) {
			expect(sameConv.delta).toBeCloseTo(proj5m.sharpe - proj5mOther.sharpe, 12);
		}
	});

	it("INV-SA3 : rejette les intervalles invalides", () => {
		const curve = buildCurve([10_000, 10_010, 10_020], FIVE_MIN_MS);
		for (const intervalMs of [0, -FIVE_MIN_MS, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(
				projectSharpe(curve, { kind: "CALENDAR_365", intervalMs }),
			).toMatchObject({ ok: false, code: "INVALID_INTERVAL" });
		}
	});

	it("INV-SA3 & INV-SA4 : rejette trou, doublon, désordre, équité invalide, rendement unique et série constante", () => {
		const valid = buildCurve([10_000, 10_010, 10_005, 10_025], FIVE_MIN_MS);

		// Trou temporel
		expect(
			projectSharpe(
				[valid[0]!, valid[1]!, { at: valid[1]!.at + 2 * FIVE_MIN_MS, equity: 10_030 }],
				{ kind: "CALENDAR_365", intervalMs: FIVE_MIN_MS },
			),
		).toMatchObject({ ok: false, code: "INVALID_EQUITY_SERIES" });

		// Doublon
		expect(
			projectSharpe(
				[valid[0]!, valid[1]!, { at: valid[1]!.at, equity: 10_030 }],
				{ kind: "CALENDAR_365", intervalMs: FIVE_MIN_MS },
			),
		).toMatchObject({ ok: false, code: "INVALID_EQUITY_SERIES" });

		// Désordre
		expect(
			projectSharpe(
				[valid[0]!, valid[2]!, valid[1]!],
				{ kind: "LEGACY_252" },
			),
		).toMatchObject({ ok: false, code: "INVALID_EQUITY_SERIES" });

		// Horodatage négatif ou non entier
		expect(
			projectSharpe(
				[
					{ at: -FIVE_MIN_MS, equity: 10_000 },
					{ at: 0, equity: 10_010 },
					{ at: FIVE_MIN_MS, equity: 10_020 },
				],
				{ kind: "CALENDAR_365", intervalMs: FIVE_MIN_MS },
			),
		).toMatchObject({ ok: false, code: "INVALID_EQUITY_SERIES" });

		// Équité nulle / négative / NaN
		for (const badEquity of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(
				projectSharpe(
					[
						valid[0]!,
						{ at: valid[1]!.at, equity: badEquity },
						valid[2]!,
					],
					{ kind: "CALENDAR_365", intervalMs: FIVE_MIN_MS },
				),
			).toMatchObject({ ok: false, code: "INVALID_EQUITY_SERIES" });
		}

		// Série incomplète (0, 1 ou 2 points => < 2 rendements)
		expect(projectSharpe([], { kind: "CALENDAR_365", intervalMs: FIVE_MIN_MS })).toMatchObject({
			ok: false,
			code: "INSUFFICIENT_RETURNS",
		});
		expect(
			projectSharpe([valid[0]!], { kind: "CALENDAR_365", intervalMs: FIVE_MIN_MS }),
		).toMatchObject({ ok: false, code: "INSUFFICIENT_RETURNS" });
		expect(
			projectSharpe([valid[0]!, valid[1]!], {
				kind: "CALENDAR_365",
				intervalMs: FIVE_MIN_MS,
			}),
		).toMatchObject({ ok: false, code: "INSUFFICIENT_RETURNS" });

		// Série constante => variance nulle
		expect(
			projectSharpe(
				buildCurve([10_000, 10_000, 10_000, 10_000], FIVE_MIN_MS),
				{ kind: "CALENDAR_365", intervalMs: FIVE_MIN_MS },
			),
		).toMatchObject({ ok: false, code: "ZERO_VARIANCE" });
	});
});
