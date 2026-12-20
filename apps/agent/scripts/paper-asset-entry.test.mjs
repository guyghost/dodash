// Historical only. Keep the prospectively fingerprinted A/B/C sandbox untouched.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolvePaperAssetEntry } from "@dodash/models";
import { expect, test, vi } from "vitest";
import { loadParityInput } from "../../../packages/backtest/scripts/parity-input.ts";
import { holdoutVersions } from "./holdout-versions.mjs";
import { abcDifference } from "./paper-abc-report.mjs";

vi.mock("agents", () => ({ Agent: class {} }));
const lab = vi.hoisted(() => ({ run: null }));
vi.mock("@dodash/models", async (original) => {
	const models = await original();
	return {
		...models,
		resolveEffectivePaperProtectionOptions(policy, options) {
			if (!lab.run)
				return models.resolveEffectivePaperProtectionOptions(policy, options);
			const opts = models.resolveEffectivePaperProtectionOptions(policy, {
				...options,
				atrAdaptiveTrailing: true,
			});
			if (policy?.atrAdaptiveMode || !opts?.atrAdaptiveTrailing)
				throw Error("PROTECTION_OPTIONS");
			lab.run.protections++;
			return opts;
		},
	};
});
vi.mock("@dodash/allocator", async (original) => {
	const allocator = await original();
	return {
		...allocator,
		allocateSignals(input) {
			const result = allocator.allocateSignals(input),
				run = lab.run;
			if (!run || !result.ok || !result.value.orders.length) return result;
			if (
				result.value.orders.length !== 1 ||
				input.combineMode !== "MAX" ||
				!input.allowShort
			)
				throw Error("NOT_A0");
			const [order] = result.value.orders;
			const { productId, side, clientOrderId, strategyIds, quantity } = order;
			const position = input.positionQuantities?.[productId];
			const decision = resolvePaperAssetEntry(run.variant, position, order);
			if (decision === "INVALID") throw Error("INVALID");
			if (decision !== "KEEP") {
				run.omitted.push({ productId, strategyIds, quantity, side });
				return allocator.allocateSignals({ ...input, signals: [] });
			}
			if (position === 0)
				run.entries.set(`${productId}:${clientOrderId}`, {
					productId,
					side,
					strategyIds,
				});
			return result;
		},
	};
});
const { runAgent } = await import("./parity-agent.ts");
const { compareTraces, fingerprint, replayMirror, summarizeArm } = await import(
	"./breakout-arms.mjs"
);
const root = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));
function sources() {
	const abc = holdoutVersions("abc"),
		hash = createHash("sha256").update(abc.analysis);
	for (const path of [
		"models/paper-asset-entry.ts",
		"apps/agent/scripts/paper-asset-entry.test.mjs",
	])
		hash.update(path).update(read(path));
	return {
		...abc,
		analysis: hash.digest("hex"),
		abc,
		breakout: holdoutVersions("holdout"),
	};
}
const sum = (items, key) => items.reduce((total, item) => total + item[key], 0);
function ledger(rows, run) {
	const open = new Map(),
		trades = [];
	for (const row of rows) {
		const { productId, positionQuantity, realizedPnl } = row;
		const fills = row.settlements.filter((s) => s.outcome === "FILLED");
		if (fills.length > 1) throw Error("MULTIPLE_FILLS");
		for (const fill of fills) {
			if (
				!Number.isFinite(fill.fee) ||
				!Number.isSafeInteger(fill.executedAt) ||
				!(fill.price > 0)
			)
				throw Error("FILL");
			if (positionQuantity) {
				const order = run.entries.get(`${productId}:${fill.clientOrderId}`);
				expect(open.has(productId)).toBe(false);
				expect(order?.side).toBe(positionQuantity > 0 ? "BUY" : "SELL");
				expect(resolvePaperAssetEntry(run.variant, 0, order)).toBe("KEEP");
				const side = positionQuantity > 0 ? "LONG" : "SHORT";
				open.set(productId, {
					key: JSON.stringify([productId, side, fill.executedAt, fill.price]),
					productId,
					side,
					strategy: order.strategyIds.join("+"),
					entryAt: fill.executedAt,
					entryPrice: fill.price,
					positionQuantity,
					entryFee: fill.fee,
					base: realizedPnl,
				});
			} else {
				const { base, ...entry } = open.get(productId);
				const fees = entry.entryFee + fill.fee,
					pnl = realizedPnl - base;
				expect(
					(fill.price - entry.entryPrice) * entry.positionQuantity - fees,
				).toBeCloseTo(pnl, 7);
				trades.push({
					...entry,
					exitAt: fill.executedAt,
					exitPrice: fill.price,
					exitFee: fill.fee,
					fees,
					pnl,
					closed: true,
				});
				open.delete(productId);
			}
		}
		if (open.has(productId) !== (positionQuantity !== 0))
			throw Error("POSITION");
	}
	expect(open.size).toBe(0);
	expect(new Set(trades.map((t) => t.key)).size).toBe(trades.length);
	return trades;
}
async function execute(engine, arm, variant) {
	const run = { variant, protections: 0, entries: new Map(), omitted: [] };
	if (lab.run) throw Error("CONCURRENT");
	lab.run = run;
	try {
		const rows = await engine(arm);
		expect(run.protections).toBeGreaterThan(0);
		return { rows, trades: ledger(rows, run), omitted: run.omitted };
	} finally {
		lab.run = null;
	}
}
function economics(arm, rows, trades, summary, reference) {
	const days = {},
		last = new Map(),
		groups = {};
	for (const row of rows) {
		const day = new Date(row.closeAt - arm.intervalMs)
			.toISOString()
			.slice(0, 10);
		const prior = last.get(row.productId) ?? arm.initialCapital;
		days[day] = (days[day] ?? 0) + (row.equity - prior);
		last.set(row.productId, row.equity);
	}
	for (const [id, p] of Object.entries(summary.byProduct)) {
		const subset = trades.filter((t) => t.productId === id);
		expect(subset.length).toBe(p.closed);
		for (const key of ["fees", "pnl"])
			expect(sum(subset, key)).toBeCloseTo(p[key], 7);
		if (reference) {
			const frozen = reference.products[id];
			for (const k of [
				"capital",
				"pnl",
				"fees",
				"closed",
				"wins",
				"maxDrawdown",
				"turnover",
				"profitFactor",
			])
				expect(p[k]).toBe(frozen[k]);
			for (const side of ["long", "short"]) {
				const items = subset.filter((t) => t.side === side.toUpperCase());
				expect(items.length).toBe(frozen[side].closed);
				expect(sum(items, "pnl")).toBeCloseTo(frozen[side].net, 7);
			}
		}
	}
	for (const t of trades) {
		const key = [t.productId, t.side, t.strategy].join(":");
		groups[key] ??= { count: 0, pnl: 0, fees: 0 };
		const group = groups[key];
		group.count++;
		group.pnl += t.pnl;
		group.fees += t.fees;
	}
	const p = summary.portfolio;
	expect(Object.values(days).reduce((a, b) => a + b, 0)).toBeCloseTo(p.pnl, 7);
	for (const k of ["fees", "pnl"])
		expect(sum(Object.values(groups), k)).toBeCloseTo(p[k], 7);
	return { days, groups, netPlus4bp: p.pnl - 0.0004 * p.turnover * p.capital };
}
function difference(c, arm) {
	const index = (x) => new Map(x.trades.map((t) => [t.key, t]));
	const { changes, ...diff } = abcDifference(
		c.portfolio,
		arm.portfolio,
		index(c),
		index(arm),
	);
	expect(Object.keys(arm.days)).toEqual(Object.keys(c.days));
	const [day, delta] = Object.entries(c.days)
		.map(([d, v]) => [d, arm.days[d] - v])
		.sort((a, b) => b[1] - a[1])[0];
	return {
		...diff,
		bestDay: day,
		delta,
		withoutBestDay: diff.pnl - delta,
		deltaPlus4bp: arm.netPlus4bp - c.netPlus4bp,
		changed: changes.filter(
			(t) => Math.abs(t.delta) > 1e-8 || t.group !== "common",
		),
	};
}
const output = process.env.PAPER_ASSET_REPORT;
test.skipIf(!output)(
	"V2/V3 — repeated A0 engines, frozen C, attributed fills, costs and matched entries",
	async () => {
		const versions = sources();
		const {
			reference,
			arms: { NO_SOLO_BREAKOUT_SHORT_ATR_TRAILING: control },
		} = JSON.parse(
			read("docs/analysis/evidence-paper-atr-trailing-2026-12-19.json"),
		);
		const assets = JSON.parse(
			read("docs/analysis/evidence-paper-abc-assets-2026-12-20.json"),
		);
		const input = await loadParityInput("PORTFOLIO");
		expect(input.datasetHash).toBe(assets.datasetHash);
		expect(input.datasetHash).toBe(reference.datasetHash);
		expect(input.configHash).toBe(reference.configHash);
		const arms = {};
		for (const variant of [
			"C",
			"BTC_RESTORE_SHORT",
			"BTC_NO_LONG",
			"XRP_NO_SHORT",
		]) {
			const configHash =
				variant === "C"
					? control.configHash
					: createHash("sha256")
							.update(JSON.stringify({ base: control.configHash, variant }))
							.digest("hex");
			const arm = { ...input, configHash };
			for (let pass = 1; pass <= 2; pass++) {
				const agent = await execute(runAgent, arm, variant),
					replay = await execute(replayMirror, arm, variant);
				const { result, traceHashes } = compareTraces(
					{ ...reference, configHash },
					versions,
					agent.rows,
					replay.rows,
				);
				expect(result.status, JSON.stringify(result.first)).toBe("MATCH");
				expect(result.compared).toBe(19196);
				expect(agent.omitted).toEqual(replay.omitted);
				expect(agent.trades).toEqual(replay.trades);
				const summary = summarizeArm(arm, replay.rows, result, traceHashes);
				const { trades, omitted } = replay;
				if (variant === "C") {
					expect(summary).toEqual(
						Object.fromEntries(
							Object.keys(summary).map((k) => [k, control[k]]),
						),
					);
					expect(traceHashes.replay).toBe(assets.arms.C.traceSha256);
					expect(
						fingerprint(
							omitted.map(({ productId, strategyIds, quantity }) => ({
								productId,
								strategyIds,
								quantity,
							})),
						),
					).toBe(control.omitted.hash);
				}
				const report = {
					...summary,
					...economics(
						arm,
						replay.rows,
						trades,
						summary,
						variant === "C" ? assets.arms.C : null,
					),
					trades,
					omitted,
				};
				if (pass === 1) arms[variant] = report;
				else expect(report).toEqual(arms[variant]);
				console.log(variant, pass, summary.portfolio.pnl);
			}
			if (variant !== "C")
				arms[variant].vsC = difference(arms.C, arms[variant]);
		}
		expect(sources()).toEqual(versions);
		writeFileSync(
			output,
			`${JSON.stringify({ reference, versions, passes: 2, arms }, null, 2)}\n`,
			{ flag: "wx" },
		);
	},
	900000,
);
