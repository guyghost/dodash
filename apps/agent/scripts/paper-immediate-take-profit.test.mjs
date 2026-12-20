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
		"models/paper-immediate-take-profit.ts",
		"apps/agent/scripts/paper-immediate-take-profit.test.mjs",
	])
		hash.update(path).update(read(path));
	return {
		...abc,
		analysis: hash.digest("hex"),
		abc,
		breakout: holdoutVersions("holdout"),
	};
}
function verify(arm, mode, rows, proposals) {
	expect(proposals.length).toBeGreaterThan(0);
	const grid = new Map(rows.map((r) => [`${r.productId}:${r.closeAt}`, r]));
	return proposals.map((p) => {
		const { productId: id, at, close, side, quantity } = p;
		const r = grid.get(`${id}:${at}`);
		expect(r.admission).toBe("APPROVED");
		expect(r.order).toMatchObject({
			side,
			quantity,
			type: mode === "C" ? "LIMIT" : "MARKET",
		});
		const when = mode === "C" ? at + arm.intervalMs : at;
		const settlements = grid
			.get(`${id}:${when}`)
			.settlements.filter(
				(f) =>
					f.parentClose === at && f.clientOrderId === r.order.clientOrderId,
			);
		expect(settlements).toHaveLength(1);
		const [f] = settlements;
		if (mode === "C") {
			expect(r.dueAt).toBe(when);
			expect(["FILLED", "CANCELLED", "EXPIRED"]).toContain(f.outcome);
		} else {
			expect(r.dueAt).toBeNull();
			expect(r.positionQuantity).toBe(0);
			expect(r.order.limitPrice).toBeNull();
			const price =
				close *
				(1 + ((side === "BUY" ? 1 : -1) * arm.broker.slippageBps) / 10000);
			expect(f).toMatchObject({
				outcome: "FILLED",
				referencePrice: close,
				executedAt: at + 1,
				quantity,
				price,
			});
			expect(f.fee).toBeCloseTo(
				(price * quantity * arm.broker.feeBps) / 10000,
				12,
			);
		}
		return { ...p, outcome: f.outcome, price: f.price, fee: f.fee };
	});
}
async function execute(engine, arm, mode) {
	const proposals = [],
		ordinary = models.evaluatePaperOpenPositionExit;
	const spy = vi
		.spyOn(models, "evaluatePaperOpenPositionExit")
		.mockImplementation((input) => {
			const d = ordinary(input),
				next = models.resolvePaperImmediateTakeProfit(mode, d);
			if (next === "INVALID") throw Error("INVALID");
			if (d.kind === "EXIT" && d.reasonCode === "PAPER_TAKE_PROFIT") {
				const { productId, lastCandle, timeframeMs } = input;
				proposals.push({
					productId,
					at: lastCandle.start + timeframeMs,
					close: lastCandle.close,
					wick: d.wickTakeProfitPrice,
					side: d.side,
					quantity: d.quantity,
				});
			}
			return next;
		});
	try {
		const { rows, run } = await runSandbox(
			engine,
			arm,
			models.ABC_PROTOCOL.arms.C.shortEntry,
			true,
		);
		return { rows, run, targets: verify(arm, mode, rows, proposals) };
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
	expect(agent.targets).toEqual(mirror.targets);
	expect(agent.run.omitted).toEqual(mirror.run.omitted);
	// A passive opening can settle at the decision close, then the TP at +1 ms.
	// Use the existing dual-fill accounting, still requiring a flat historical end.
	const dual = [];
	for (const r of mirror.rows) {
		const fills = r.settlements.filter((f) => f.outcome === "FILLED");
		if (fills.length < 2) continue;
		const [entry, exit] = fills;
		expect(mode).toBe("TP_MARKET");
		expect(fills).toHaveLength(2);
		expect(entry.executedAt).toBe(r.closeAt);
		expect(exit.executedAt).toBe(r.closeAt + 1);
		const target = mirror.targets.find(
			(t) => t.at === r.closeAt && t.productId === r.productId,
		);
		expect(target?.wick).toBeNull();
		const pnl =
			(exit.price - entry.price) *
				entry.quantity *
				(target.side === "SELL" ? 1 : -1) -
			entry.fee -
			exit.fee;
		dual.push({
			productId: r.productId,
			at: r.closeAt,
			entry: entry.price,
			exit: exit.price,
			pnl,
		});
	}
	const summary = summarizeArm(
		arm,
		mirror.rows,
		result,
		traceHashes,
		dual.length > 0,
	);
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
	for (const x of dual) {
		const t = [...trades.values()].find((t) => {
			const [id, , at] = JSON.parse(t.key);
			return id === x.productId && at === x.at;
		});
		expect(t?.pnl).toBeCloseTo(x.pnl, 7);
	}
	const days = daysFor(arm, mirror.rows);
	expect(Object.values(days).reduce((a, b) => a + b, 0)).toBeCloseTo(p.pnl, 7);
	return {
		...summary,
		days,
		netPlus4bp: p.pnl - 0.0004 * p.capital * p.turnover,
		dual,
		targets: mirror.targets,
		omitted: mirror.run.omitted,
		trades: [...trades.values()],
	};
}
function difference(c, market) {
	const index = (x) => new Map(x.trades.map((t) => [t.key, t]));
	const diff = abcDifference(
		c.portfolio,
		market.portfolio,
		index(c),
		index(market),
	);
	expect(Object.keys(c.days)).toEqual(Object.keys(market.days));
	const [day, delta] = Object.entries(c.days)
		.map(([d, v]) => [d, market.days[d] - v])
		.sort((a, b) => b[1] - a[1])[0];
	return {
		...diff,
		bestDay: day,
		delta,
		withoutBestDay: diff.pnl - delta,
		deltaPlus4bp: market.netPlus4bp - c.netPlus4bp,
	};
}
const output = process.env.PAPER_TP_REPORT;
test.skipIf(!output)(
	"V2/V3 — C and TP_MARKET twice, actual close fills and paired economics",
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
		for (const mode of ["C", "TP_MARKET"]) {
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
					read("docs/analysis/evidence-paper-exit-cost-2026-12-20.json"),
				);
				expect(
					first.targets.map((t) => [t.productId, t.at, t.outcome]),
				).toEqual(
					audit.attempts
						.filter((t) => t.reason === "PAPER_TAKE_PROFIT")
						.map((t) => [t.id, t.at, t.outcome]),
				);
			}
			expect(await pass(mode, arm, reference, versions)).toEqual(first);
			arms[mode] = first;
		}
		const comparison = difference(arms.C, arms.TP_MARKET);
		expect(sources()).toEqual(versions);
		writeFileSync(
			output,
			`${JSON.stringify({ versions, reference, passes: 2, arms, comparison }, null, 2)}\n`,
			{ flag: "wx" },
		);
	},
	600000,
);
