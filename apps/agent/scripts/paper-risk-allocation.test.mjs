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
		"models/paper-risk-allocation.ts",
		"apps/agent/scripts/paper-risk-allocation.test.mjs",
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
	const spy = vi
		.spyOn(models, "computePaperRiskBasedAllocationBounds")
		.mockImplementation((input) => {
			const result = models.resolvePaperRiskAllocation(mode, input, arm.broker);
			if (result === "INVALID") throw Error("INVALID_ALLOCATION");
			return result;
		});
	try {
		const { rows, run } = await runSandbox(
			engine,
			arm,
			models.ABC_PROTOCOL.arms.C.shortEntry,
			true,
		);
		expect(spy).toHaveBeenCalled();
		return { rows, run };
	} finally {
		spy.mockRestore();
	}
}
function verifyRisk(arm, mode, rows, trades) {
	const decisions = new Map(),
		open = new Map();
	let total = 0,
		orders = 0;
	for (const r of rows) {
		const id = r.productId;
		for (const f of r.settlements) {
			if (f.outcome !== "FILLED") continue;
			const prior = open.get(id);
			if (prior) {
				expect(f.quantity).toBe(prior.quantity);
				expect(r.positionQuantity).toBe(0);
				expect(prior.pnl).toBeCloseTo(
					prior.sign * f.quantity * (f.price - prior.price) - prior.fee - f.fee,
					7,
				);
				open.delete(id);
				continue;
			}
			const info = decisions.get(f.clientOrderId);
			expect(info.id).toBe(id);
			expect(info.price).toBe(f.price);
			const key = JSON.stringify([
				id,
				info.sign > 0 ? "LONG" : "SHORT",
				f.executedAt,
				f.price,
			]);
			const t = trades.get(key);
			expect(t).toBeDefined();
			expect(f.quantity).toBe(info.quantity);
			Object.assign(t, info, { fee: f.fee, lossOver: -t.pnl > info.budget });
			open.set(id, t);
			total += t.notional;
		}
		if (!r.reservation) continue;
		expect(r.positionQuantity).toBe(0);
		const candles = arm.candles[id],
			i = (r.closeAt - candles[0].start) / arm.intervalMs - 1;
		const price = candles[i].close,
			atr = arm.snapshots[id][i].atr;
		expect(r.order.limitPrice).toBe(price);
		const sign = r.order.side === "BUY" ? 1 : -1,
			quantity = r.order.quantity,
			notional = price * quantity,
			budget = Math.max(2, r.cash * 0.0006);
		expect(r.reservation).toBeCloseTo(notional, 7);
		// Reconstruct actual-side cash loss independently of the two-sided model ceiling.
		const average = price * (1 + sign * 0.0001),
			distance = Math.max(average * 0.005, atr * 1.8);
		const loss = (margin) => {
			const fill = (average - sign * (distance + margin)) * (1 - sign * 0.0002);
			return (
				quantity * (sign * (price - fill) + price * 0.0001 + fill * 0.0006)
			);
		};
		const risk = loss(0),
			buffered = loss(atr);
		if (mode !== "C")
			expect(mode === "NET_STOP" ? risk : buffered).toBeLessThanOrEqual(
				budget + 1e-7,
			);
		decisions.set(r.order.clientOrderId, {
			id,
			price,
			sign,
			quantity,
			notional,
			budget,
			risk,
			buffered,
		});
		orders++;
	}
	expect(open.size).toBe(0);
	expect(orders).toBe(decisions.size);
	expect([...trades.values()].every((t) => t.budget > 0)).toBe(true);
	return { orders, total };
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
	const agentTrades = ledger(agent);
	const risk = verifyRisk(arm, mode, mirror.rows, trades);
	expect(verifyRisk(arm, mode, agent.rows, agentTrades)).toEqual(risk);
	expect(agentTrades).toEqual(trades);
	const days = daysFor(arm, mirror.rows);
	expect(Object.values(days).reduce((a, b) => a + b, 0)).toBeCloseTo(p.pnl, 7);
	return {
		...summary,
		days,
		netPlus4bp: p.pnl - 0.0004 * p.capital * p.turnover,
		risk,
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
const output = process.env.PAPER_RISK_ALLOCATION_REPORT;
test.skipIf(!output)(
	"V2/V3 — C and risk budgets twice, entry limits and paired economics",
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
		for (const mode of ["C", "NET_STOP", "NET_BUFFER"]) {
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
					read(
						"docs/analysis/evidence-paper-risk-allocation-audit-2026-12-20.json",
					),
				);
				expect(audit.trace).toBe(first.traceHashes.replay);
				for (const t of first.trades)
					expect(t.risk).toBeCloseTo(
						audit.trades.find((a) => a.key === t.key).risk,
						7,
					);
			} else expect(first.risk.total).toBeLessThan(arms.C.risk.total);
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
