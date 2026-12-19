import { expect, it } from "vitest";
import {
	resolvePaperBreakoutHoldout as decide,
	BREAKOUT_CONFIGS as hashes,
	BREAKOUT_HOLDOUT as window,
} from "./paper-breakout-holdout.js";

const grid = {
	products: window.products,
	intervalMs: 300000,
	firstClose: window.startAt + 300000,
	count: 4608,
	datasetHash: "a".repeat(64),
};
const traceHashes = { agent: "b".repeat(64), replay: "c".repeat(64) };
const sharpe = {
	ok: true,
	sharpe: 0.1,
	observations: 4608,
	convention: { kind: "CALENDAR_365", intervalMs: 300000 },
} as const;
const portfolio = {
	pnl: 2,
	closed: 30,
	maxDrawdown: 0.25,
	profitFactor: 1.151,
	sharpe,
};
const candidate = {
	portfolio,
	traceHashes,
	repeated: { ...traceHashes },
	configHash: hashes.A0_5M_NO_BRK,
	datasetHash: grid.datasetHash,
	compared: 18432,
	parity: "MATCH",
};
const reference = {
	...candidate,
	configHash: hashes.A0_5M_LIVE,
	portfolio: { ...portfolio, pnl: 1 },
	traceHashes: { agent: "d".repeat(64), replay: "e".repeat(64) },
	repeated: { agent: "d".repeat(64), replay: "e".repeat(64) },
};
const input = { asOf: window.endAt, grid, reference, candidate };
it("V1: aucune décision intermédiaire ; fenêtre fixe même après la collecte", () => {
	expect(window.archiveStart).toBe(Date.parse("2026-12-19T07:20:00Z"));
	expect(window.count + window.warmup).toBe(4808);
	expect(decide({ asOf: window.endAt - 1 })).toBe("WAITING");
	expect(decide({ asOf: window.endAt })).toBe("INVALID");
	expect(decide({ ...input, asOf: NaN })).toBe("INVALID");
	expect(decide({ ...input, asOf: window.endAt + 86400000 })).toBe("CONFIRMED");
	for (const patch of [
		{ firstClose: window.startAt },
		{ intervalMs: 60000 },
		{ count: 4607 },
		{ products: [...grid.products].reverse() },
		{ datasetHash: "" },
	])
		expect(decide({ ...input, grid: { ...grid, ...patch } })).toBe("INVALID");
});
it("V2: configurations, archive, couverture et répétitions des deux moteurs exigées", () => {
	for (const patch of [
		{ configHash: reference.configHash },
		{ datasetHash: "f".repeat(64) },
		{ compared: 18431 },
		{ parity: "DIVERGENT" },
		{ repeated: reference.traceHashes },
		{ traceHashes: reference.traceHashes, repeated: reference.traceHashes },
		{ repeated: { ...traceHashes, replay: "" } },
	])
		expect(decide({ ...input, candidate: { ...candidate, ...patch } })).toBe(
			"INVALID",
		);
	expect(decide({ ...input, reference: candidate })).toBe("INVALID");
});
it("V4: 29 clôtures ou indicateur indisponible ne permettent pas de conclure", () => {
	for (const arm of ["reference", "candidate"] as const)
		expect(
			decide({
				...input,
				[arm]: { ...input[arm], portfolio: { ...portfolio, closed: 29 } },
			}),
		).toBe("INCONCLUSIVE");
	for (const patch of [
		{ sharpe: { ok: false } as const },
		{ profitFactor: null },
	])
		expect(
			decide({
				...input,
				candidate: { ...candidate, portfolio: { ...portfolio, ...patch } },
			}),
		).toBe("INCONCLUSIVE");
	for (const patch of [
		{ closed: -1 },
		{ maxDrawdown: NaN },
		{ pnl: Infinity },
		{ sharpe: { ...sharpe, observations: 1 } },
	])
		expect(
			decide({
				...input,
				candidate: { ...candidate, portfolio: { ...portfolio, ...patch } },
			}),
		).toBe("INVALID");
});
it("V4: PnL strict, drawdown inclusif et seuils absolus du candidat", () => {
	expect(decide(input)).toBe("CONFIRMED");
	for (const patch of [
		{ pnl: 1 },
		{ profitFactor: 1.15 },
		{ sharpe: { ...sharpe, sharpe: 0 } },
		{ maxDrawdown: 0.251 },
	])
		expect(
			decide({
				...input,
				candidate: { ...candidate, portfolio: { ...portfolio, ...patch } },
			}),
		).toBe("NOT_CONFIRMED");
	expect(
		decide({
			...input,
			reference: {
				...reference,
				portfolio: { ...portfolio, pnl: 1, maxDrawdown: 0.24 },
			},
		}),
	).toBe("NOT_CONFIRMED");
	expect(
		decide({
			...input,
			reference: { ...reference, portfolio: { ...portfolio, pnl: -1 } },
			candidate: { ...candidate, portfolio: { ...portfolio, pnl: 0 } },
		}),
	).toBe("NOT_CONFIRMED");
});
