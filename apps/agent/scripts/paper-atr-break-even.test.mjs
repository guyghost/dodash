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
		"models/paper-atr-break-even.ts",
		"apps/agent/scripts/paper-atr-break-even.test.mjs",
	])
		hash.update(path).update(read(path));
	return {
		...abc,
		analysis: hash.digest("hex"),
		abc,
		breakout: holdoutVersions("holdout"),
	};
}
function priceGrid(arm) {
	const grid = new Map();
	for (const id of arm.products) {
		const bars = arm.candles[id];
		for (let i = arm.warmup; i < bars.length; i++) {
			const bar = bars[i],
				key = `${bar.start + arm.intervalMs}:${bar.close}`,
				atr = arm.snapshots[id][i].atr;
			if (grid.has(key) || !Number.isFinite(atr) || atr <= 0)
				throw Error("INVALID_SNAPSHOT");
			grid.set(key, { id, atr });
		}
	}
	expect(grid.size).toBe(19196);
	return grid;
}
async function execute(engine, arm, mode) {
	const events = [],
		grid = priceGrid(arm),
		seen = new Set();
	const record = (id, at, close, prior, stopLossPrice) => {
		const point = grid.get(`${at}:${close}`);
		expect(point.id).toBe(id);
		events.push({ id, at, close, atr: point.atr, prior, stopLossPrice });
	};
	const spy =
		mode === "C"
			? null
			: vi
					.spyOn(models, "resolvePaperBreakEven")
					.mockImplementation((input) => {
						const key = `${input.closeAt}:${input.close}`,
							point = grid.get(key);
						if (!point || seen.has(key)) throw Error("INVALID_MARK");
						seen.add(key);
						return models.resolvePaperAtrBreakEven(mode, input, point.atr);
					});
	try {
		const { rows, run } = await runSandbox(
			engine,
			mode === "C"
				? arm
				: { ...arm, breakEvenDiagnostic: { mode: "NET_AT_CLOSE", record } },
			models.ABC_PROTOCOL.arms.C.shortEntry,
			true,
		);
		expect(seen.size).toBe(mode === "C" ? 0 : 19196);
		expect(events.length > 0).toBe(mode !== "C");
		const index = new Map(rows.map((r) => [`${r.productId}:${r.closeAt}`, r]));
		for (const e of events) {
			const r = index.get(`${e.id}:${e.at}`);
			expect(r.dueAt).toBeNull();
			expect(e.at - e.prior.enteredAt).toBeGreaterThanOrEqual(arm.intervalMs);
			expect(r.protection).toEqual({
				...e.prior,
				stopLossPrice: e.stopLossPrice,
			});
			expect(
				(e.stopLossPrice - e.prior.stopLossPrice) * r.positionQuantity,
			).toBeGreaterThan(0);
		}
		return { rows, run, events };
	} finally {
		spy?.mockRestore();
	}
}
function exits(rows, trades, events) {
	const open = new Map();
	for (const row of rows)
		for (const f of row.settlements) {
			if (f.outcome !== "FILLED") continue;
			const id = row.productId,
				prior = open.get(id);
			if (prior) {
				prior.exitAt = f.executedAt;
				prior.exitPrice = f.price;
				open.delete(id);
				continue;
			}
			const key = JSON.stringify([
				id,
				row.positionQuantity > 0 ? "LONG" : "SHORT",
				f.executedAt,
				f.price,
			]);
			const t = trades.get(key);
			expect(t).toBeDefined();
			open.set(id, t);
		}
	expect(open.size).toBe(0);
	for (const e of events) {
		const t = [...trades.values()].find(
			(t) => t.productId === e.id && JSON.parse(t.key)[2] === e.prior.enteredAt,
		);
		expect(t.exitAt).toBeGreaterThanOrEqual(e.at + 300000);
		expect(t.armedAt).toBeUndefined();
		t.armedAt = e.at;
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
	expect(agent.events).toEqual(mirror.events);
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
	exits(mirror.rows, trades, mirror.events);
	const days = daysFor(arm, mirror.rows);
	expect(Object.values(days).reduce((a, b) => a + b, 0)).toBeCloseTo(p.pnl, 7);
	return {
		...summary,
		days,
		netPlus4bp: p.pnl - 0.0004 * p.capital * p.turnover,
		events: mirror.events,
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
	const candidates = index(variant);
	const audit = JSON.parse(
		read("docs/analysis/evidence-paper-positive-closes-2026-12-20.json"),
	);
	function cohort(ts) {
		const linked = ts.map((t) => [t, candidates.get(t.key)]);
		const earlier = linked.filter(([a, b]) => b && b.exitAt < a.exitAt);
		return {
			total: ts.length,
			matched: linked.filter(([, b]) => b).length,
			armed: linked.filter(([, b]) => b?.armedAt).length,
			earlier: earlier.length,
			earlierDelta: earlier.reduce((n, [a, b]) => n + b.pnl - a.pnl, 0),
			flips: earlier.filter(([a, b]) => a.pnl > 0 !== b.pnl > 0).length,
		};
	}
	const winners = cohort(c.trades.filter((t) => t.pnl > 0));
	const losses = cohort(
		c.trades.filter(
			(t) => t.pnl < 0 && audit.trades.find((x) => x.key === t.key)?.best > 0,
		),
	);
	expect(winners.total).toBe(72);
	expect(losses.total).toBe(19);
	return {
		winners,
		losses,
		...diff,
		bestDay: day,
		delta,
		withoutBestDay: diff.pnl - delta,
		deltaPlus4bp: variant.netPlus4bp - c.netPlus4bp,
	};
}
const output = process.env.PAPER_ATR_BREAK_EVEN_REPORT;
test.skipIf(!output)(
	"V2/V3 — C and net protection twice, arming and exits and paired economics",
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
		for (const mode of ["C", "FIXED_45", "ATR_1"]) {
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
				for (const t of first.trades) {
					const ref = control.trades.find((x) => x.key === t.key);
					expect(t.exitAt).toBe(ref.exitAt);
					expect(t.exitPrice).toBe(ref.exitPrice);
				}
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
