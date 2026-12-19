// P1.5c/d — sandbox confined to this Vitest module, no runtime switch.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolvePaperShortEntry } from "@dodash/models";
import { expect, test, vi } from "vitest";
import { loadParityInput } from "../../../packages/backtest/scripts/parity-input.ts";
import {
	compareTraces,
	fingerprint,
	replayMirror,
	summarizeArm,
} from "./breakout-arms.mjs";
import { breakoutVersions } from "./breakout-versions.mjs";
import { runAgent } from "./parity-agent.ts";

vi.mock("agents", () => ({ Agent: class {} }));
const sandbox = vi.hoisted(() => ({ current: null }));
vi.mock("@dodash/allocator", async (importOriginal) => {
	const original = await importOriginal();
	return {
		...original,
		allocateSignals(input) {
			const result = original.allocateSignals(input);
			const run = sandbox.current;
			if (!run || !result.ok || !result.value.orders.length) return result;
			const [order] = result.value.orders;
			const { productId, clientOrderId, strategyIds, side, quantity } = order;
			const position = input.positionQuantities?.[productId];
			if (
				!Number.isFinite(position) ||
				result.value.orders.length !== 1 ||
				input.combineMode !== "MAX" ||
				!input.allowShort
			)
				throw Error("NOT_A0");
			if (resolvePaperShortEntry(run.mode, position, order) === "OMIT_SHORT") {
				run.omitted.push({ productId, strategyIds, quantity });
				// Return the real allocator's NO_ACTION shape; never re-net opposing signals.
				return original.allocateSignals({ ...input, signals: [] });
			}
			if (position === 0)
				run.entries.set(`${productId}:${clientOrderId}`, { side, strategyIds });
			return result;
		},
	};
});
async function execute(engine, arm, mode) {
	const run = { mode, omitted: [], entries: new Map() };
	sandbox.current = run;
	try {
		const rows = await engine(arm);
		const trades = [],
			open = new Map();
		for (const row of rows) {
			const { productId, positionQuantity, realizedPnl } = row;
			const fill = row.settlements.find((s) => s.outcome === "FILLED");
			if (!fill) continue;
			if (positionQuantity) {
				const order = run.entries.get(`${productId}:${fill.clientOrderId}`);
				expect(order?.side).toBe(positionQuantity > 0 ? "BUY" : "SELL");
				const strategy = order.strategyIds.join("+");
				if (positionQuantity < 0) {
					expect(mode).not.toBe("LONG_ONLY");
					if (mode === "NO_SOLO_BREAKOUT_SHORT")
						expect(strategy).not.toBe("breakout");
				}
				open.set(productId, {
					key: `${productId}:${fill.executedAt}`,
					side: positionQuantity > 0 ? "LONG" : "SHORT",
					strategy,
					positionQuantity,
					base: realizedPnl,
				});
			} else {
				const entry = open.get(productId);
				expect(entry).toBeDefined();
				trades.push({ ...entry, net: realizedPnl - entry.base });
				open.delete(productId);
			}
		}
		expect(open.size).toBe(0);
		return { rows, trades, omitted: run.omitted };
	} finally {
		sandbox.current = null;
	}
}
function totals(trades) {
	return { count: trades.length, net: trades.reduce((s, t) => s + t.net, 0) };
}
function opportunities(reference, trades, side) {
	const index = (ts) =>
		new Map(ts.filter((t) => t.side === side).map((t) => [t.key, t]));
	const before = index(reference),
		after = index(trades);
	const partition = (a, b, shared) =>
		totals([...a.values()].filter((t) => b.has(t.key) === shared));
	return {
		total: totals([...after.values()]),
		sharedBefore: partition(before, after, true),
		sharedAfter: partition(after, before, true),
		lost: partition(before, after, false),
		added: partition(after, before, false),
	};
}
const output = process.env.PAPER_SHORT_REPORT;
test.skipIf(!output)(
	"P1.5c/d V2/V3 — three frozen configurations, repeated agent and mirror",
	async () => {
		const control = JSON.parse(
			readFileSync(
				new URL(
					"../../../docs/analysis/evidence-paper-breakout-comparison-2026-12-19.json",
					import.meta.url,
				),
				"utf8",
			),
		);
		const input = await loadParityInput("PORTFOLIO");
		const versions = breakoutVersions("short");
		expect(input.datasetHash).toBe(control.reference.datasetHash);
		expect(input.configHash).toBe(control.reference.configHash);
		expect(input.products).toEqual(control.reference.products);
		const arms = {};
		let reference;
		for (const mode of ["OFF", "LONG_ONLY", "NO_SOLO_BREAKOUT_SHORT"]) {
			const configHash =
				mode === "OFF"
					? input.configHash
					: createHash("sha256")
							.update(JSON.stringify({ base: input.configHash, mode }))
							.digest("hex");
			const arm = { ...input, configHash };
			const agent = await execute(runAgent, arm, mode);
			const replay = await execute(replayMirror, arm, mode);
			const { result, traceHashes } = compareTraces(
				{ ...control.reference, configHash },
				versions,
				agent.rows,
				replay.rows,
			);
			expect(result.status, JSON.stringify(result.first)).toBe("MATCH");
			expect(result.compared).toBe(19196);
			expect(agent.omitted).toEqual(replay.omitted);
			const summary = summarizeArm(arm, replay.rows, result, traceHashes);
			const { trades, omitted } = replay;
			if (mode === "OFF") {
				expect(summary).toEqual(control.arms.A0_5M_LIVE);
				reference = trades;
				expect(omitted).toHaveLength(0);
			} else expect(omitted.length).toBeGreaterThan(0);
			const repeated = {};
			for (const [name, engine] of Object.entries({
				agent: runAgent,
				replay: replayMirror,
			})) {
				const again = await execute(engine, arm, mode);
				expect(again.omitted).toEqual(omitted);
				repeated[name] = fingerprint(again.rows);
			}
			expect(repeated).toEqual(traceHashes);
			const long = opportunities(reference, trades, "LONG"),
				short = opportunities(reference, trades, "SHORT");
			expect(long.total.count + short.total.count).toBe(
				summary.portfolio.closed,
			);
			expect(long.total.net + short.total.net).toBeCloseTo(
				summary.portfolio.pnl,
				8,
			);
			arms[mode] = {
				...summary,
				repeated,
				long,
				short,
				omitted: {
					count: omitted.length,
					hash: fingerprint(omitted),
					byProduct: Object.fromEntries(
						input.products.map((id) => [
							id,
							omitted.filter((o) => o.productId === id).length,
						]),
					),
				},
			};
			console.log(mode, summary.portfolio.pnl, arms[mode].omitted.count);
		}
		expect(breakoutVersions("short")).toEqual(versions);
		writeFileSync(
			output,
			`${JSON.stringify({ scope: "DESCRIPTIVE_ONLY", reference: control.reference, versions, arms }, null, 2)}\n`,
			{ flag: "wx" },
		);
	},
	600000,
);
