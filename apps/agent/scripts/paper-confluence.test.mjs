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
		"models/paper-confluence.ts",
		"apps/agent/scripts/paper-confluence.test.mjs",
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
	const ordinary = models.filterPaperEntrySignals,
		decisions = new Map(),
		skipped = [];
	const spy = vi
		.spyOn(models, "filterPaperEntrySignals")
		.mockImplementation((input) => {
			const kept = ordinary(input),
				signals = kept.map((x) => x.signal),
				adx = input.indicators.trendStrength;
			const action = models.resolvePaperConfluence(
				mode,
				adx,
				input.signals,
				signals,
			);
			if (action === "INVALID")
				throw Error(JSON.stringify({ mode, adx, raw: input.signals, signals }));
			const active = signals.filter((s) => s.side !== "HOLD");
			if (active.length) {
				const id = input.productId,
					at = input.triggeredAt,
					ids = active.map((s) => s.strategyId).sort();
				decisions.set(`${id}:${at}`, { action, active });
				if (action === "OMIT") skipped.push({ id, at, adx, ids });
			}
			return action === "OMIT" ? [] : kept;
		});
	try {
		const { rows, run } = await runSandbox(
			engine,
			arm,
			models.ABC_PROTOCOL.arms.C.shortEntry,
			true,
		);
		const contributors = new Map(),
			intents = [];
		let omissions = 0;
		for (const r of rows) {
			const d = decisions.get(`${r.productId}:${r.closeAt}`);
			if (d?.action === "OMIT") {
				expect(r.order).toBeNull();
				omissions++;
			}
			if (!r.order) continue;
			const k = `${r.productId}:${r.order.clientOrderId}`,
				entry = run.entries.get(k);
			if (!entry) continue;
			expect(d?.action).toBe("KEEP");
			expect(entry.strategyIds).toEqual(
				d.active
					.filter((s) => s.side === entry.side)
					.map((s) => s.strategyId)
					.sort(),
			);
			contributors.set(k, entry.strategyIds.join("+"));
			intents.push([
				r.productId,
				r.closeAt,
				entry.side,
				r.order.quantity,
				entry.strategyIds,
			]);
		}
		expect(omissions).toBe(skipped.length);
		expect(skipped.length > 0).toBe(mode !== "C");
		return { rows, run, contributors, intents, skipped };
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
	expect(agent.skipped).toEqual(mirror.skipped);
	expect(agent.run.omitted).toEqual(mirror.run.omitted);
	// Client IDs are local to each engine; pair the actual orders by decision.
	expect(agent.intents).toEqual(mirror.intents);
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
	let count = 0;
	for (const r of mirror.rows)
		for (const f of r.settlements) {
			if (f.outcome !== "FILLED") continue;
			const strategy = mirror.contributors.get(
				`${r.productId}:${f.clientOrderId}`,
			);
			if (!strategy) continue;
			const t = trades.get(
				JSON.stringify([
					r.productId,
					r.positionQuantity > 0 ? "LONG" : "SHORT",
					f.executedAt,
					f.price,
				]),
			);
			expect(t).toBeDefined();
			t.strategy = strategy;
			t.quantity = f.quantity;
			count++;
			if (mode === "DUAL_ONLY") expect(strategy).toBe("breakout+ema-cross");
		}
	expect(count).toBe(p.closed);
	const days = daysFor(arm, mirror.rows);
	expect(Object.values(days).reduce((a, b) => a + b, 0)).toBeCloseTo(p.pnl, 7);
	return {
		...summary,
		days,
		netPlus4bp: p.pnl - 0.0004 * p.capital * p.turnover,
		skipped: mirror.skipped,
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
const output = process.env.PAPER_CONFLUENCE_REPORT;
test.skipIf(!output)(
	"V2/V3 — C and confluence modes twice, actual entry contributors and paired economics",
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
		for (const mode of ["C", "ADX_AFTER", "REQUIRE_SURVIVOR", "DUAL_ONLY"]) {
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
				const audit = JSON.parse(
					read("docs/analysis/evidence-paper-confluence-audit-2026-12-20.json"),
				);
				expect(audit.trace).toBe(first.traceHashes.replay);
				expect(audit.matches).toHaveLength(108);
				for (const t of first.trades)
					expect(t.strategy).toBe(
						control.trades.find((x) => x.key === t.key)?.strategy,
					);
				for (const m of audit.matches.filter((m) => m.key))
					expect(first.trades.find((x) => x.key === m.key)?.strategy).toBe(
						[...m.keep].sort().join("+"),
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
