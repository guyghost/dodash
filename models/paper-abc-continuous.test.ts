import { expect, it } from "vitest";
import {
	continuousBatch,
	ABC_CONTINUOUS as manifest,
	resolveContinuousFreshness,
	resolvePaperAbcContinuous,
	validateContinuousBatch,
} from "./paper-abc-continuous.js";

const control = { state: "waiting", stopped: false, cursor: 0 } as const;
const { firstClose, intervalMs } = manifest;
const tick = {
	control,
	manifest,
	now: firstClose + 60_000,
	event: "TICK",
} as const;

it("V1 : fenêtre UTC fixe après janvier, 8 064 lots et aucun verdict hérité", () => {
	expect(manifest).toMatchObject({
		runId: "ABC-20270202-v1",
		mode: "PAPER_ONLY",
		transport: "SYNTHETIC",
		archiveStart: Date.UTC(2027, 1, 1, 7, 20),
		startAt: Date.UTC(2027, 1, 2),
		firstClose: Date.UTC(2027, 1, 2, 0, 5),
		endAt: Date.UTC(2027, 2, 2),
		count: 8064,
		warmup: 200,
		intervalMs: 300000,
		broker: { feeBps: 6, makerFeeBps: 1, slippageBps: 2 },
		portfolioRisk: { maxGrossExposure: 20000, maxDailyLoss: 1000 },
	});
	expect(manifest).not.toHaveProperty("criteria");
	expect(manifest.count * manifest.products.length * 3).toBe(96768);
	expect(
		resolvePaperAbcContinuous({ ...tick, now: firstClose + 59_999 }).code,
	).toBe("WAIT");
	expect(resolvePaperAbcContinuous(tick)).toMatchObject({
		effect: "FETCH",
		nextClose: firstClose,
	});
});

it("V1 : C1/C2 sans armement implicite, explicite ou tardif", () => {
	const idle = { ...tick, control: { ...control, state: "idle" as const } };
	expect(resolvePaperAbcContinuous(idle).code).toBe("DISABLED");
	for (const now of [manifest.startAt - 1, manifest.startAt, firstClose])
		expect(resolvePaperAbcContinuous({ ...idle, now, event: "ARM" }).code).toBe(
			"PREFLIGHT_FAILED",
		);
});

it("V1/V3 : sonde autonome, aucune tolérance à 15:00 même si le cron disparaît", () => {
	for (const now of [NaN, -1, 0.1, Infinity, Number.MAX_SAFE_INTEGER])
		expect(resolvePaperAbcContinuous({ ...tick, now }).code).toBe(
			"INVALID_GRID",
		);
	expect(resolveContinuousFreshness(control, firstClose + 899999)).toBe(
		"FRESH",
	);
	expect(resolveContinuousFreshness(control, firstClose + 900000)).toBe(
		"LAG_LIMIT",
	);
	expect(
		resolveContinuousFreshness({ ...control, cursor: 1 }, firstClose + 900000),
	).toBe("FRESH");
	expect(
		resolveContinuousFreshness(
			{ ...control, cursor: 1 },
			firstClose + intervalMs + 900000,
		),
	).toBe("LAG_LIMIT");
});

it("V3 : RESET humain seulement après réconciliation, sans réarmer le run", () => {
	for (const state of ["halted", "failed"] as const) {
		const command = {
			...tick,
			control: { state, stopped: true, cursor: 3 },
			event: "RESET" as const,
		};
		expect(resolvePaperAbcContinuous(command).state).toBe(state);
		expect(
			resolvePaperAbcContinuous({ ...command, evidence: { humanReset: true } })
				.state,
		).toBe(state);
		expect(
			resolvePaperAbcContinuous({
				...command,
				evidence: { humanReset: true, reconciled: true },
			}),
		).toEqual({
			state: "idle",
			effect: "NONE",
			code: "RESET",
			nextClose: null,
		});
		expect(command.control.cursor).toBe(3);
	}
});

it("V3 : jointure OHLCV, absence finale distincte de trou, doublon ou révision", () => {
	function series(index: number) {
		return manifest.products.map((productId) => ({
			productId,
			candles: [0, 1].map((i) => ({
				start: manifest.startAt + (index + i - 1) * intervalMs,
				open: 10,
				high: 11,
				low: 9,
				close: 10,
				volume: 1,
			})),
		}));
	}
	const last = continuousBatch(series(1));
	const close = firstClose + 2 * intervalMs;
	const check = (s: ReturnType<typeof series>) =>
		validateContinuousBatch(continuousBatch(s), close, last);
	expect(check(series(2))).toBe("BATCH_READY");
	const missing = series(2);
	missing[1]!.candles.pop();
	expect(check(missing)).toBe("SOURCE_UNAVAILABLE");
	for (const change of [
		{ start: close - intervalMs },
		{ start: close },
		{ volume: 2 },
		{ high: 5 },
		{ open: NaN },
		{ low: 0 },
		{ volume: -1 },
	]) {
		const revised = series(2);
		Object.assign(revised[1]!.candles[0]!, change);
		expect(check(revised)).toBe("INVALID_GRID");
	}
	const swapped = series(2).reverse();
	expect(check(swapped)).toBe("INVALID_GRID");
	expect(check(series(3))).toBe("INVALID_GRID");
});
