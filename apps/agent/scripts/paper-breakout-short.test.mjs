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
// Every passive intent in A0 settles on the next primary close before policy.
// Verify that invariant independently on the resulting rows of both engines.
vi.mock("@dodash/models", async (importOriginal) => {
	const models = await importOriginal();
	const { allocateSignals } = await vi.importActual("@dodash/allocator");
	return {
		...models,
		// Switch only the already-modelled trailing option, not atrAdaptiveMode
		// (which would also alter entry confidence and ordinary signal exits).
		resolveEffectivePaperProtectionOptions(policy, options) {
			return models.resolveEffectivePaperProtectionOptions(
				policy,
				sandbox.current?.atr
					? { ...options, atrAdaptiveTrailing: true }
					: options,
			);
		},
		evaluatePaperOpenPositionExit(input) {
			const ordinary = models.evaluatePaperOpenPositionExit(input);
			const run = sandbox.current;
			if (!run?.timed || ordinary.kind === "EXIT") return ordinary;
			const {
				productId,
				positionQuantity,
				averagePrice,
				enteredAt,
				timeframeMs: intervalMs,
				lastCandle,
			} = input;
			const closeAt = lastCandle.start + intervalMs;
			const side = positionQuantity > 0 ? "SELL" : "BUY";
			// Identify an ordinary reduction using the real MAX netting. Closing size is
			// independent of free collateral, spread and execution style in this profile.
			let existingExit = false;
			if (ordinary.signals.some((s) => s.side === side)) {
				const preview = allocateSignals({
					agentId: "preview",
					cycleId: "preview",
					decisionId: "preview",
					signals: ordinary.signals,
					marketPrices: { [productId]: lastCandle.close },
					positionQuantities: { [productId]: positionQuantity },
					allowShort: true,
					combineMode: "MAX",
					closeFullPositionOnSell: true,
					minNetQuantity: run.arm.minNetQuantity,
					capitalAvailable: 0,
					maxDecisionNotional: run.arm.maxDecisionNotional,
				});
				if (!preview.ok) throw Error(preview.error.code);
				existingExit = preview.value.orders.length > 0;
			}
			const decision = models.resolvePaperTimeExit({
				mode: "LOSS_AT_15M",
				intervalMs,
				closeAt,
				enteredAt,
				positionQuantity,
				averagePrice,
				close: lastCandle.close,
				...run.arm.broker,
				pending: false,
				existingExit,
			});
			if (decision === "INVALID_TIME_EXIT") throw Error(decision);
			if (decision === "KEEP") return ordinary;
			run.proposals.push({
				productId,
				enteredAt,
				closeAt,
				side,
				quantity: Math.abs(positionQuantity),
			});
			return {
				kind: "EXIT",
				reasonCode: decision,
				quantity: Math.abs(positionQuantity),
				side,
				forceMarketExecution: true,
				wickTakeProfitPrice: null,
			};
		},
	};
});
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
function verifyTimed(rows, proposals) {
	const grid = new Map(rows.map((r) => [`${r.productId}:${r.closeAt}`, r]));
	const keys = new Set();
	for (const r of rows) {
		if (r.dueAt === null) continue;
		const next = grid.get(`${r.productId}:${r.dueAt}`);
		expect(r.dueAt).toBe(r.closeAt + 300000);
		expect(
			next.settlements.some(
				(s) =>
					s.clientOrderId === r.order.clientOrderId &&
					s.parentClose === r.closeAt,
			),
		).toBe(true);
	}
	return proposals.map((p) => {
		const key = `${p.productId}:${p.closeAt}`;
		expect(keys.has(key)).toBe(false);
		keys.add(key);
		const r = grid.get(key),
			entry = grid.get(`${p.productId}:${p.enteredAt}`);
		expect(p.closeAt - p.enteredAt).toBe(900000);
		expect(
			entry.settlements.some(
				(s) => s.outcome === "FILLED" && s.executedAt === p.enteredAt,
			),
		).toBe(true);
		expect(r.settlements.some((s) => s.reason === "PRIOR_STOP")).toBe(false);
		expect(r.order).toMatchObject({
			type: "MARKET",
			side: p.side,
			quantity: p.quantity,
		});
		expect(r.dueAt).toBeNull();
		const fills = r.settlements.filter((s) => s.outcome === "FILLED");
		if (r.admission === "APPROVED") {
			expect(fills).toHaveLength(1);
			expect(fills[0]).toMatchObject({
				clientOrderId: r.order.clientOrderId,
				quantity: p.quantity,
				executedAt: p.closeAt + 1,
			});
			expect(r.positionQuantity).toBe(0);
		} else {
			expect(r.admission).toBe("REJECTED");
			expect(fills).toHaveLength(0);
		}
		return {
			...p,
			admission: r.admission,
			rejection: r.rejection,
			filled: fills.length === 1,
		};
	});
}
async function execute(engine, arm, mode, variant) {
	const protect = variant === combined,
		timed = variant === timeMode,
		atr = variant === atrMode;
	const events = [];
	const record = (productId, closeAt, close, prior, stopLossPrice) =>
		events.push({ productId, closeAt, close, prior, stopLossPrice });
	const run = {
		mode,
		arm,
		timed,
		atr,
		proposals: [],
		omitted: [],
		entries: new Map(),
	};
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
		return {
			rows,
			trades,
			events,
			timedExits: timed ? verifyTimed(rows, run.proposals) : [],
			omitted: run.omitted,
		};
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
const atrMode = "NO_SOLO_BREAKOUT_SHORT_ATR_TRAILING";
const timeMode = "NO_SOLO_BREAKOUT_SHORT_LOSS_AT_15M";
function versionsFor(timed) {
	const v = breakoutVersions("short");
	if (timed)
		v.analysis = createHash("sha256")
			.update(v.analysis)
			.update(
				readFileSync(
					new URL("../../../models/paper-time-exit.ts", import.meta.url),
				),
			)
			.digest("hex");
	return v;
}
const combined = "NO_SOLO_BREAKOUT_SHORT_NET_AT_CLOSE";
for (const [output, study, modes] of [
	[
		process.env.PAPER_SHORT_REPORT,
		"P1.5c/d V2/V3",
		["OFF", "LONG_ONLY", target],
	],
	[process.env.PAPER_ATR_REPORT, "P1.5g adaptive trailing", [target, atrMode]],
	[process.env.PAPER_TIME_REPORT, "P1.5f V2/V3", [target, timeMode]],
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
			const versions = versionsFor(modes.includes(timeMode));
			expect(input.datasetHash).toBe(control.reference.datasetHash);
			expect(input.configHash).toBe(control.reference.configHash);
			expect(input.products).toEqual(control.reference.products);
			const arms = {};
			let reference;
			const extra = {};
			const comparison = modes[0] === target;
			let controlRows;
			for (const name of modes) {
				const protect = name === combined;
				const timed = name === timeMode;
				const mode = comparison ? target : name;
				const configHash =
					mode === "OFF"
						? input.configHash
						: createHash("sha256")
								.update(JSON.stringify({ base: input.configHash, mode: name }))
								.digest("hex");
				const arm = { ...input, configHash };
				const agent = await execute(runAgent, arm, mode, name);
				const replay = await execute(replayMirror, arm, mode, name);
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
				expect(agent.timedExits).toEqual(replay.timedExits);
				const summary = summarizeArm(arm, replay.rows, result, traceHashes);
				const { trades, omitted } = replay;
				if (mode === "OFF") {
					expect(summary).toEqual(control.arms.A0_5M_LIVE);
					reference = trades;
					expect(omitted).toHaveLength(0);
				} else expect(omitted.length).toBeGreaterThan(0);
				if (comparison && name === target) {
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
					controlRows = replay.rows;
					if (!modes.includes(atrMode))
						extra.timeAudit = timeAudit(input, replay.rows, trades);
				}
				if (timed || name === atrMode) {
					extra.paired = compareExits(reference, trades);
					const i = replay.rows.findIndex(
						(r, i) =>
							r.protection?.stopLossPrice !==
								controlRows[i].protection?.stopLossPrice ||
							JSON.stringify(r.order) !== JSON.stringify(controlRows[i].order),
					);
					expect(i).toBeGreaterThanOrEqual(0);
					const describe = (r) => ({
						productId: r.productId,
						closeAt: r.closeAt,
						stop: r.protection?.stopLossPrice ?? null,
						order: r.order,
					});
					extra.firstChange = {
						before: describe(controlRows[i]),
						after: describe(replay.rows[i]),
					};
					if (name === atrMode) {
						expect(extra.firstChange.before.stop).not.toBe(
							extra.firstChange.after.stop,
						);
						expect(replay.rows[i].signals).toEqual(controlRows[i].signals);
					}
				}
				if (timed) {
					expect(agent.timedExits.length).toBeGreaterThan(0);
					extra.proposals = agent.timedExits;
					for (const proposal of agent.timedExits) {
						if (!proposal.filled) continue;
						const trade = trades.find(
							(t) => t.key === `${proposal.productId}:${proposal.enteredAt}`,
						);
						expect(trade.net).toBeLessThan(0);
						expect(trade.exitAt).toBe(proposal.closeAt + 1);
					}
					const first = agent.timedExits[0];
					expect(first.closeAt).toBe(extra.firstChange.after.closeAt);
					const baseline = extra.timeAudit.observations.find(
						(t) => t.key === `${first.productId}:${first.enteredAt}`,
					);
					expect(baseline.hypothetical).toBeLessThan(0);
					const actual = trades.find((t) => t.key === baseline.key);
					if (first.filled)
						expect(actual.net).toBeCloseTo(baseline.hypothetical, 7);
				}
				if (protect) {
					extra.tightenings = agent.events;
					extra.paired = compareExits(reference, trades);
				}
				const repeated = {};
				for (const [engineName, engine] of Object.entries({
					agent: runAgent,
					replay: replayMirror,
				})) {
					const again = await execute(engine, arm, mode, name);
					expect(again.events).toEqual(agent.events);
					expect(again.timedExits).toEqual(agent.timedExits);
					expect(again.omitted).toEqual(omitted);
					repeated[engineName] = fingerprint(again.rows);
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
			expect(versionsFor(modes.includes(timeMode))).toEqual(versions);
			writeFileSync(
				output,
				`${JSON.stringify({ scope: "DESCRIPTIVE_ONLY", reference: control.reference, versions, arms, ...extra }, null, 2)}\n`,
				{ flag: "wx" },
			);
		},
		600000,
	);
