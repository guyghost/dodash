// Historical comparison only. Use C's unchanged Vitest sandbox for both engines.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { holdoutVersions } from "./holdout-versions.mjs";
import { abcDifference, abcLedger } from "./paper-abc-report.mjs";
import { runSandbox } from "./paper-abc-sandbox.mjs";

const models = await import("@dodash/models");
const { loadParityInput } = await import(
	"../../../packages/backtest/scripts/parity-input.ts"
);
const { runAgent } = await import("./parity-agent.ts");
const { compareTraces, replayMirror, summarizeArm } = await import(
	"./breakout-arms.mjs"
);
const root = new URL("../../../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root));
function sources() {
	const abc = holdoutVersions("abc"),
		hash = createHash("sha256").update(abc.analysis);
	for (const path of [
		"models/paper-atr-distance.ts",
		"apps/agent/scripts/paper-atr-distance.test.mjs",
	])
		hash.update(path).update(read(path));
	return {
		...abc,
		analysis: hash.digest("hex"),
		abc,
		breakout: holdoutVersions("holdout"),
	};
}
async function execute(engine, arm, mode) {
	const ordinary = models.resolveEffectivePaperProtectionOptions;
	const spy = vi
		.spyOn(models, "resolveEffectivePaperProtectionOptions")
		.mockImplementation((policy, options) => {
			const result = models.resolvePaperAtrDistance(
				mode,
				ordinary(policy, options),
			);
			if (result === "INVALID") throw Error("INVALID");
			return result;
		});
	try {
		const { rows, run } = await runSandbox(
			engine,
			arm,
			models.ABC_PROTOCOL.arms.C.shortEntry,
			true,
		);
		const stops = [],
			last = new Map();
		for (const r of rows) {
			const p = r.protection,
				id = r.productId,
				prev = last.get(id);
			last.set(id, p);
			if (!r.positionQuantity) continue;
			if (!p) throw Error("MISSING_PROTECTION");
			if (prev && prev.enteredAt === p.enteredAt) {
				expect(
					(p.stopLossPrice - prev.stopLossPrice) * r.positionQuantity,
				).toBeGreaterThanOrEqual(0);
				expect(p.takeProfitPrice).toBe(prev.takeProfitPrice);
			}
			if (!prev || p.stopLossPrice !== prev.stopLossPrice)
				stops.push({
					id,
					at: r.closeAt,
					entry: p.enteredAt,
					side: p.side,
					stop: p.stopLossPrice,
					target: p.takeProfitPrice,
				});
		}
		expect(stops.length).toBeGreaterThan(0);
		return { rows, run, stops };
	} finally {
		spy.mockRestore();
	}
}
function daysFor(arm, rows) {
	const days = {},
		last = new Map();
	for (const r of rows) {
		const day = new Date(r.closeAt - arm.intervalMs).toISOString().slice(0, 10);
		days[day] =
			(days[day] ?? 0) +
			(r.equity - (last.get(r.productId) ?? arm.initialCapital));
		last.set(r.productId, r.equity);
	}
	return days;
}
async function pass(mode, arm, reference, versions) {
	const agent = await execute(runAgent, arm, mode),
		mirror = await execute(replayMirror, arm, mode);
	const { result, traceHashes } = compareTraces(
		{ ...reference, configHash: arm.configHash },
		versions,
		agent.rows,
		mirror.rows,
	);
	expect(result.status, JSON.stringify(result.first)).toBe("MATCH");
	expect(result.compared).toBe(19196);
	expect(agent.stops).toEqual(mirror.stops);
	expect(agent.run.omitted).toEqual(mirror.run.omitted);
	const summary = summarizeArm(arm, mirror.rows, result, traceHashes);
	const p = summary.portfolio;
	expect(p.open ?? 0).toBe(0);
	expect(p.limits.pending ?? 0).toBe(0);
	expect(p.closed * 2).toBe(result.agent.filled);
	const ledger = (x) =>
		abcLedger(x.rows, x.run.entries, {
			...summary,
			shortEntry: models.ABC_PROTOCOL.arms.C.shortEntry,
			portfolio: { ...p, open: 0 },
		});
	const trades = ledger(mirror);
	expect(ledger(agent)).toEqual(trades);
	const days = daysFor(arm, mirror.rows);
	expect(Object.values(days).reduce((a, b) => a + b, 0)).toBeCloseTo(p.pnl, 7);
	return {
		...summary,
		days,
		netPlus4bp: p.pnl - 0.0004 * p.capital * p.turnover,
		stops: mirror.stops,
		omitted: mirror.run.omitted,
		trades: [...trades.values()],
	};
}
function difference(c, variant) {
	const index = (x) => new Map(x.trades.map((t) => [t.key, t]));
	const diff = abcDifference(
		c.portfolio,
		variant.portfolio,
		index(c),
		index(variant),
	);
	expect(Object.keys(c.days)).toEqual(Object.keys(variant.days));
	const [day, delta] = Object.entries(c.days)
		.map(([d, v]) => [d, variant.days[d] - v])
		.sort((a, b) => b[1] - a[1])[0];
	return {
		...diff,
		bestDay: day,
		delta,
		withoutBestDay: diff.pnl - delta,
		deltaPlus4bp: variant.netPlus4bp - c.netPlus4bp,
	};
}
const output = process.env.PAPER_ATR_DISTANCE_REPORT;
test.skipIf(!output)(
	"V2/V3 — C and ATR distances twice, monotone protection and paired economics",
	async () => {
		const versions = sources(),
			{
				reference,
				arms: { C: control },
			} = JSON.parse(
				read("docs/analysis/evidence-paper-asset-entry-2026-12-20.json"),
			);
		const input = await loadParityInput("PORTFOLIO");
		expect(input.datasetHash).toBe(reference.datasetHash);
		expect(input.configHash).toBe(reference.configHash);
		expect(control.configHash).toBe(models.ABC_PROTOCOL.arms.C.configHash);
		const arms = {};
		for (const mode of ["C", "TIGHT", "WIDE"]) {
			const configHash =
				mode === "C"
					? control.configHash
					: createHash("sha256")
							.update(JSON.stringify({ base: control.configHash, mode }))
							.digest("hex");
			const arm = { ...input, configHash };
			const first = await pass(mode, arm, reference, versions);
			if (mode === "C") {
				for (const key of [
					"traceHashes",
					"portfolio",
					"byProduct",
					"days",
					"netPlus4bp",
					"orders",
				])
					expect(first[key]).toEqual(control[key]);
				expect(first.omitted).toEqual(
					control.omitted.map(({ productId, strategyIds, quantity }) => ({
						productId,
						strategyIds,
						quantity,
					})),
				);
			} else {
				const changed = first.stops.filter((t) =>
					arms.C.stops.some(
						(c) =>
							c.id === t.id &&
							c.entry === t.entry &&
							c.at === t.at &&
							c.side === t.side &&
							c.stop !== t.stop,
					),
				);
				expect(changed.length).toBeGreaterThan(0);
			}
			expect(await pass(mode, arm, reference, versions)).toEqual(first);
			arms[mode] = first;
		}
		const comparison = Object.fromEntries(
			Object.keys(arms)
				.filter((m) => m !== "C")
				.map((m) => [m, difference(arms.C, arms[m])]),
		);
		expect(sources()).toEqual(versions);
		writeFileSync(
			output,
			`${JSON.stringify({ versions, reference, passes: 2, arms, comparison }, null, 2)}\n`,
			{ flag: "wx" },
		);
	},
	600000,
);
