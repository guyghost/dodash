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
		"models/paper-reentry.ts",
		"apps/agent/scripts/paper-reentry.test.mjs",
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
	const exit = models.evaluatePaperOpenPositionExit,
		filter = models.filterPaperEntrySignals;
	const lastStop = new Map(),
		stops = [],
		blocked = [];
	const exitSpy = vi
		.spyOn(models, "evaluatePaperOpenPositionExit")
		.mockImplementation((input) => {
			const d = exit(input);
			if (d.kind === "EXIT" && d.reasonCode === "PAPER_STOP_LOSS") {
				expect(d.forceMarketExecution).toBe(true);
				const id = input.productId,
					at = input.lastCandle.start + input.timeframeMs;
				lastStop.set(id, at + 1);
				stops.push({ id, at, side: d.side, quantity: d.quantity });
			}
			return d;
		});
	const entrySpy = vi
		.spyOn(models, "filterPaperEntrySignals")
		.mockImplementation((input) => {
			const kept = filter(input),
				{ productId: id, triggeredAt: at, lastTradeAt: last } = input;
			const stop = lastStop.get(id) ?? null;
			const decision = models.resolvePaperReentry(mode, at, last, stop);
			if (decision === "INVALID") throw Error("INVALID_REENTRY");
			if (decision === "KEEP") return kept;
			const signals = kept
				.map((t) => t.signal)
				.filter((s) => s.side !== "HOLD")
				.map((s) => [s.strategyId, s.side]);
			if (signals.length) blocked.push({ id, at, last, stop, signals });
			return [];
		});
	try {
		const { rows, run } = await runSandbox(
			engine,
			arm,
			models.ABC_PROTOCOL.arms.C.shortEntry,
			true,
		);
		const grid = new Map(rows.map((r) => [`${r.productId}:${r.closeAt}`, r]));
		for (const { id, at, side, quantity } of stops) {
			const r = grid.get(`${id}:${at}`);
			expect(r.order).toMatchObject({ type: "MARKET", side, quantity });
			expect(r.lastTradeAt).toBe(at + 1);
			expect(r.positionQuantity).toBe(0);
			const fills = r.settlements.filter(
				(f) => f.clientOrderId === r.order.clientOrderId,
			);
			expect(fills).toHaveLength(1);
			expect(fills[0]).toMatchObject({
				outcome: "FILLED",
				executedAt: at + 1,
				quantity,
			});
		}
		expect(blocked.length > 0).toBe(mode !== "C");
		for (const b of blocked) {
			const r = grid.get(`${b.id}:${b.at}`);
			expect(r.order).toBeNull();
			expect(r.lastTradeAt).toBe(b.last);
			expect(r.positionQuantity).toBe(0);
			expect(b.at - b.last).toBeGreaterThanOrEqual(900000);
			expect(b.at - b.last).toBeLessThan(3600000);
			if (mode === "STOP_60") expect(b.last).toBe(b.stop);
		}
		for (const r of rows) {
			if (
				!r.order ||
				!run.entries.has(`${r.productId}:${r.order.clientOrderId}`) ||
				r.lastTradeAt === null
			)
				continue;
			const fixed = stops.some(
				(t) => t.id === r.productId && t.at + 1 === r.lastTradeAt,
			);
			const wait =
				mode === "ALL_60" || (mode === "STOP_60" && fixed) ? 3600000 : 900000;
			expect(r.closeAt - r.lastTradeAt).toBeGreaterThanOrEqual(wait);
		}
		return { rows, run, stops, blocked };
	} finally {
		entrySpy.mockRestore();
		exitSpy.mockRestore();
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
	expect(agent.blocked).toEqual(mirror.blocked);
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
		blocked: mirror.blocked,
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
const output = process.env.PAPER_REENTRY_REPORT;
test.skipIf(!output)(
	"V2/V3 — C and reentry waits twice, verified exits and paired economics",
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
		for (const mode of ["C", "STOP_60", "ALL_60"]) {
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
				const { exits } = JSON.parse(
					read("docs/analysis/evidence-paper-exit-cost-2026-12-20.json"),
				);
				const fixed = exits.filter((x) => x.reason === "PAPER_STOP_LOSS");
				expect(fixed).toHaveLength(35);
				expect(first.stops.map((x) => [x.id, x.at + 1]).sort()).toEqual(
					fixed.map((x) => [x.id, x.at]).sort(),
				);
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
