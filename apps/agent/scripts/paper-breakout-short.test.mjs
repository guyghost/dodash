// P1.5c/d — sandbox confined to this Vitest module, no runtime switch.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createOrderIntent } from "@dodash/domain";
import { resolvePaperShortEntry } from "@dodash/models";
import { executePaperOrder } from "@dodash/paper-execution";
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
async function execute(engine, arm, mode, protect = false) {
	const events = [];
	const record = (productId, closeAt, close, prior, stopLossPrice) =>
		events.push({ productId, closeAt, close, prior, stopLossPrice });
	const run = { mode, omitted: [], entries: new Map() };
	sandbox.current = run;
	try {
		const rows = await engine(
			protect
				? { ...arm, breakEvenDiagnostic: { mode: "NET_AT_CLOSE", record } }
				: arm,
		);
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
					productId,
					entryAt: fill.executedAt,
					entryPrice: fill.price,
					side: positionQuantity > 0 ? "LONG" : "SHORT",
					strategy,
					positionQuantity,
					base: realizedPnl,
				});
			} else {
				const entry = open.get(productId);
				expect(entry).toBeDefined();
				trades.push({
					...entry,
					exitAt: fill.executedAt,
					exitPrice: fill.price,
					net: realizedPnl - entry.base,
				});
				open.delete(productId);
			}
		}
		expect(open.size).toBe(0);
		return { rows, trades, events, omitted: run.omitted };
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
function compareExits(before, after) {
	const byEntry = new Map(after.map((t) => [t.key, t]));
	const changed = [],
		resized = [],
		lost = [];
	for (const t of before) {
		const next = byEntry.get(t.key);
		if (!next || next.side !== t.side || next.entryPrice !== t.entryPrice) {
			lost.push(t);
			continue;
		}
		byEntry.delete(t.key);
		const pair = {
			key: t.key,
			side: t.side,
			before: t.net,
			after: next.net,
			exitBefore: t.exitAt,
			exitAfter: next.exitAt,
			delta: next.net - t.net,
		};
		if (next.exitAt !== t.exitAt || next.exitPrice !== t.exitPrice)
			changed.push(pair);
		else if (next.positionQuantity !== t.positionQuantity) resized.push(pair);
		else expect(next.net).toBeCloseTo(t.net, 8);
	}
	const added = [...byEntry.values()];
	const delta =
		[...changed, ...resized].reduce((s, t) => s + t.delta, 0) +
		totals(added).net -
		totals(lost).net;
	expect(delta).toBeCloseTo(totals(after).net - totals(before).net, 7);
	return { changed, resized, added: totals(added), lost: totals(lost), delta };
}
function eligible(row, entryAt) {
	return (
		row?.positionQuantity !== 0 &&
		row?.dueAt === null &&
		row.closeAt - entryAt === 900000
	);
}
test("V5 — exact 15-minute close only, never flat or pending", () => {
	const row = { positionQuantity: -1, dueAt: null, closeAt: 1200000 };
	expect(eligible(row, 300000)).toBe(true);
	expect(eligible(row, 300001)).toBe(false);
	expect(eligible({ ...row, dueAt: 1500000 }, 300000)).toBe(false);
	expect(eligible({ ...row, positionQuantity: 0 }, 300000)).toBe(false);
});
function timeAudit(input, rows, trades) {
	const grid = new Map(rows.map((r) => [`${r.productId}:${r.closeAt}`, r]));
	const observations = [];
	for (const t of trades) {
		const at = t.entryAt + 900000;
		if (t.exitAt <= at) continue;
		const row = grid.get(`${t.productId}:${at}`);
		expect(row).toBeDefined();
		if (!eligible(row, t.entryAt)) continue;
		expect(row.positionQuantity).toBe(t.positionQuantity);
		const mark = (row.equity - row.cash) / row.positionQuantity;
		const intent = createOrderIntent({
			clientOrderId: t.key,
			decisionId: t.key,
			productId: t.productId,
			strategyIds: t.strategy.split("+"),
			side: t.side === "LONG" ? "SELL" : "BUY",
			quantity: Math.abs(t.positionQuantity),
			type: "MARKET",
			limitPrice: null,
		});
		if (!intent.ok) throw Error(intent.error.code);
		const exit = executePaperOrder(
			{
				cash: row.cash,
				positionQuantity: row.positionQuantity,
				averagePrice: row.averagePrice,
			},
			intent.value,
			mark,
			at + 1,
			{ ...input.broker, allowShort: true },
		);
		if (!exit.ok) throw Error(exit.error.code);
		expect(exit.value.portfolio.positionQuantity).toBe(0);
		const hypothetical =
			exit.value.portfolio.cash - input.initialCapital - t.base;
		observations.push({
			key: t.key,
			side: t.side,
			hypothetical,
			net: t.net,
			delta: hypothetical - t.net,
		});
	}
	function summary(group) {
		const net = totals(group).net,
			hypothetical = group.reduce((s, t) => s + t.hypothetical, 0);
		return {
			count: group.length,
			net,
			hypothetical,
			delta: hypothetical - net,
			finalWins: group.filter((t) => t.net > 0).length,
		};
	}
	const underwater = observations.filter((t) => t.hypothetical < 0);
	return {
		all: summary(observations),
		underwater: summary(underwater),
		longUnderwater: summary(underwater.filter((t) => t.side === "LONG")),
		shortUnderwater: summary(underwater.filter((t) => t.side === "SHORT")),
		observations,
	};
}
const target = "NO_SOLO_BREAKOUT_SHORT";
const combined = "NO_SOLO_BREAKOUT_SHORT_NET_AT_CLOSE";
for (const [output, study, modes] of [
	[
		process.env.PAPER_SHORT_REPORT,
		"P1.5c/d V2/V3",
		["OFF", "LONG_ONLY", target],
	],
	[process.env.PAPER_COMBINED_REPORT, "P1.5e V4/V5", [target, combined]],
])
	test.skipIf(!output)(
		`${study} — frozen configurations, repeated agent and mirror`,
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
			const extra = {};
			const comparison = modes.includes(combined);
			for (const name of modes) {
				const protect = name === combined;
				const mode = protect ? target : name;
				const configHash =
					mode === "OFF"
						? input.configHash
						: createHash("sha256")
								.update(JSON.stringify({ base: input.configHash, mode: name }))
								.digest("hex");
				const arm = { ...input, configHash };
				const agent = await execute(runAgent, arm, mode, protect);
				const replay = await execute(replayMirror, arm, mode, protect);
				const { result, traceHashes } = compareTraces(
					{ ...control.reference, configHash },
					versions,
					agent.rows,
					replay.rows,
				);
				expect(result.status, JSON.stringify(result.first)).toBe("MATCH");
				expect(result.compared).toBe(19196);
				expect(agent.omitted).toEqual(replay.omitted);
				expect(agent.events).toEqual(replay.events);
				const summary = summarizeArm(arm, replay.rows, result, traceHashes);
				const { trades, omitted } = replay;
				if (mode === "OFF") {
					expect(summary).toEqual(control.arms.A0_5M_LIVE);
					reference = trades;
					expect(omitted).toHaveLength(0);
				} else expect(omitted.length).toBeGreaterThan(0);
				if (comparison && !protect) {
					const frozen = JSON.parse(
						readFileSync(
							new URL(
								"../../../docs/analysis/evidence-paper-short-entry-2026-12-19.json",
								import.meta.url,
							),
							"utf8",
						),
					).arms[target];
					expect(summary.traceHashes).toEqual(frozen.traceHashes);
					expect(summary.portfolio).toEqual(frozen.portfolio);
					expect(fingerprint(omitted)).toBe(frozen.omitted.hash);
					reference = trades;
					extra.timeAudit = timeAudit(input, replay.rows, trades);
				}
				if (protect) {
					extra.tightenings = agent.events;
					extra.paired = compareExits(reference, trades);
				}
				const repeated = {};
				for (const [name, engine] of Object.entries({
					agent: runAgent,
					replay: replayMirror,
				})) {
					const again = await execute(engine, arm, mode, protect);
					expect(again.events).toEqual(agent.events);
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
				arms[name] = {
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
			}
			expect(breakoutVersions("short")).toEqual(versions);
			writeFileSync(
				output,
				`${JSON.stringify({ scope: "DESCRIPTIVE_ONLY", reference: control.reference, versions, arms, ...extra }, null, 2)}\n`,
				{ flag: "wx" },
			);
		},
		600000,
	);
