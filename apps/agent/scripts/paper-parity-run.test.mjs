import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	comparePaperReplayParity,
	filterPaperEntrySignals,
} from "@dodash/models";
import { expect, test, vi } from "vitest";
import { loadParityInput } from "../../../packages/backtest/scripts/parity-input.ts";
import { runReplay } from "../../../packages/backtest/scripts/parity-replay.ts";
import { runAgent, runAgentRecovery } from "./parity-agent.ts";

vi.mock("agents", () => ({ Agent: class {} }));
const output = process.env.PAPER_PARITY_REPORT;
const root = new URL("../../../", import.meta.url);
function version(paths) {
	const hash = createHash("sha256");
	for (const file of paths)
		hash.update(file).update(readFileSync(new URL(file, root)));
	return hash.digest("hex");
}
function fingerprint(rows) {
	const hash = createHash("sha256");
	for (const row of rows) hash.update(JSON.stringify(row)).update("\n");
	return hash.digest("hex");
}
function manifest(input, mode, anchor, dailyMode, priorStopMode) {
	const series = input.candles[input.products[0]];
	return {
		scope: input.scope,
		priorStop: { agent: "STOP_FIRST", replay: priorStopMode },
		dailyRisk: { agent: "PREVIOUS_MARK", replay: dailyMode },
		passiveAnchor: { agent: "SETTLEMENT_CLOSE", replay: anchor },
		market: { agent: "PAPER_WAKE", replay: mode, wakeOffsetMs: 1 },
		products: input.products,
		firstClose: series[input.warmup].start + input.intervalMs,
		count: series.length - input.warmup,
		intervalMs: input.intervalMs,
		initialCapital: input.initialCapital,
		datasetHash: input.datasetHash,
		configHash: input.configHash,
		convention: input.policy.passiveExecution,
		portfolioRisk: input.portfolioRisk,
	};
}
// Analyse secondaire : rapproche le même parent MARKET sans déplacer le fill
// dans la comparaison chronologique. Ne suppose pas des tailles identiques.
function markets(rows) {
	const ids = new Map();
	const fills = new Map();
	for (const r of rows) {
		if (r.order?.type === "MARKET")
			ids.set(r.order.clientOrderId, r.order.side);
		for (const s of r.settlements) {
			const side = ids.get(s.clientOrderId);
			if (side && s.outcome === "FILLED")
				fills.set(`${r.productId}:${s.parentClose}:${side}`, s);
		}
	}
	return fills;
}
function pairedMarkets(left, right) {
	const agent = markets(left),
		replay = markets(right);
	let paired = 0,
		different = 0,
		timeDifferences = 0;
	const gaps = [];
	let first = null;
	for (const [parent, a] of agent) {
		const b = replay.get(parent);
		if (!b) continue;
		paired++;
		if (a.executedAt !== b.executedAt) timeDifferences++;
		const gap = Math.abs(b.referencePrice / a.referencePrice - 1) * 10000;
		gaps.push(gap);
		if (Math.abs(a.referencePrice - b.referencePrice) > 1e-8) {
			different++;
			first ??= { parent, agent: a.referencePrice, replay: b.referencePrice };
		}
	}
	gaps.sort((a, b) => a - b);
	return {
		paired,
		agentOnly: agent.size - paired,
		replayOnly: replay.size - paired,
		different,
		timeDifferences,
		p95AbsoluteBps: gaps[Math.ceil(paired * 0.95) - 1] ?? null,
		first,
	};
}
// Le même créneau et le même sens ne garantissent pas une quantité identique.
function passiveDiagnostics(left, right) {
	const entries = (rows) => {
		const pending = new Map();
		const fills = new Map();
		for (const r of rows) {
			if (r.order?.type === "LIMIT")
				pending.set(
					r.order.clientOrderId,
					`${r.productId}:${r.closeAt}:${r.order.side}`,
				);
			for (const s of r.settlements) {
				const key = pending.get(s.clientOrderId);
				if (key && s.outcome === "FILLED")
					fills.set(key, {
						immediate: s.protection,
						updated: r.protection,
						price: s.price,
						quantity: s.quantity,
					});
			}
		}
		return fills;
	};
	const agent = entries(left),
		replay = entries(right);
	const result = {
		paired: 0,
		agentOnly: [],
		replayOnly: [],
		protectedPairs: 0,
		immediatePresence: 0,
		updatedPresence: 0,
		immediateExtreme: 0,
		immediateStop: 0,
		updatedExtreme: 0,
		updatedStop: 0,
		first: null,
	};
	for (const [parent, a] of agent) {
		const b = replay.get(parent);
		if (!b) {
			result.agentOnly.push(parent);
			continue;
		}
		result.paired++;
		if (a.immediate && b.immediate) result.protectedPairs++;
		for (const stage of ["immediate", "updated"]) {
			if (!a[stage] || !b[stage]) {
				if (a[stage] !== b[stage]) {
					result[`${stage}Presence`]++;
					result.first ??= {
						parent,
						stage,
						field: "presence",
						agent: a,
						replay: b,
					};
				}
				continue;
			}
			for (const [field, suffix] of [
				["extremePrice", "Extreme"],
				["stopLossPrice", "Stop"],
			]) {
				if (Math.abs(a[stage][field] - b[stage][field]) <= 1e-8) continue;
				result[stage + suffix]++;
				result.first ??= { parent, stage, field, agent: a, replay: b };
			}
		}
	}
	for (const parent of replay.keys())
		if (!agent.has(parent)) result.replayOnly.push(parent);
	return result;
}
// Contrôle du seul délai sur la même observation ETH (aucune injection dans le rejeu).
function ethProbe(input, rows) {
	const productId = "ETH-USD",
		triggeredAt = Date.UTC(2026, 11, 7, 5, 10);
	const events = rows.filter(
		(r) =>
			r.productId === productId &&
			[
				triggeredAt - 900000,
				triggeredAt - 600000,
				triggeredAt,
				triggeredAt + 300000,
				triggeredAt + 600000,
			].includes(r.closeAt),
	);
	expect(events).toHaveLength(5);
	const row = events[2],
		series = input.candles[productId];
	const index = series.findIndex(
		(c) => c.start + input.intervalMs === triggeredAt,
	);
	const cooldown = [899999, 900000, 900001].map((elapsedMs) => {
		const retained = filterPaperEntrySignals({
			productId,
			triggeredAt,
			timeframeMs: input.intervalMs,
			lastTradeAt: triggeredAt - elapsedMs,
			riskCooldownMs: input.risk.cooldownMs,
			candles: series.slice(index + 1 - input.warmup, index + 1),
			indicators: input.snapshots[productId][index],
			previousIndicators: input.snapshots[productId][index - 1],
			leaderIndicators: input.leaderIndicatorsByStart[series[index].start],
			signals: row.signals,
		})
			.filter((s) => s.signal.side !== "HOLD")
			.map((s) => `${s.signal.strategyId}:${s.signal.side}`);
		return { elapsedMs, retained };
	});
	return { events, cooldown };
}
// Localiser les écarts résiduels sans remplacer les observations ni les verdicts.
const isXrp = (r) => r.productId === "XRP-USD" && r.closeAt === 1795958700000;
function residuals(agent, replay) {
	const dailyByProductDay = {};
	let missingStrategies = 0,
		withPriorStop = 0;
	for (const [i, a] of agent.entries()) {
		const b = replay[i];
		if (a.productId !== b?.productId || a.closeAt !== b.closeAt)
			throw Error("MISALIGNED_ROWS");
		if (!a.signals.length && b.signals.length) {
			missingStrategies++;
			if (
				[a, b].every((r) =>
					r.settlements.some((s) => s.reason === "PRIOR_STOP"),
				)
			)
				withPriorStop++;
		}
		const delta = a.dailyPnl - b.dailyPnl;
		if (Math.abs(delta) <= 1e-8) continue;
		const key = `${a.productId}:${new Date(a.closeAt).toISOString().slice(0, 10)}`;
		dailyByProductDay[key] ??= {
			first: a.closeAt,
			count: 0,
			min: delta,
			max: delta,
		};
		const day = dailyByProductDay[key];
		day.count++;
		day.min = Math.min(day.min, delta);
		day.max = Math.max(day.max, delta);
	}
	return { dailyByProductDay, missingStrategies, withPriorStop };
}
function save(name, obj) {
	writeFileSync(
		join(output, `${name}.json`),
		`${JSON.stringify(obj, null, 2)}\n`,
		{ flag: "wx" },
	);
}

// Campagne lourde, explicite et hors ligne. La suite normale ne crée aucun fichier.
test.skipIf(!output)(
	"PP6 — quatre poches, deux moteurs, rejeu intégral avec et sans interruption",
	async () => {
		mkdirSync(output);
		const common = [
			"packages/backtest/scripts/parity-config.ts",
			"packages/backtest/scripts/parity-input.ts",
			"packages/backtest/scripts/parity-indicators.ts",
			"packages/backtest/scripts/parity-indicators.pl",
			"packages/paper-execution/src/index.ts",
			"models/paper-signal-policy.ts",
			"models/paper-breakout-regime.ts",
			"models/paper-position-protection.ts",
			"models/paper-break-even.ts",
			"models/daily-risk.ts",
			"models/paper-valuation.ts",
			"models/paper-passive-order.ts",
			"models/paper-passive-runtime.ts",
			"packages/risk/src/risk.ts",
		];
		const agentVersion = version([
			...common,
			"apps/agent/scripts/parity-agent.ts",
			"apps/agent/src/interpreter.ts",
			"apps/agent/src/trading-agent.ts",
			"apps/agent/src/passive-store.ts",
			"apps/agent/src/paper-order-store.ts",
		]);
		const replayVersion = version([
			...common,
			"models/paper-market-execution.ts",
			"models/paper-replay-daily-risk.ts",
			"models/paper-replay-prior-stop.ts",
			"models/paper-passive-protection.ts",
			"packages/backtest/scripts/parity-leader.ts",
			"packages/backtest/scripts/parity-replay.ts",
			"packages/backtest/src/replay.ts",
			"packages/backtest/src/passive-replay.ts",
		]);
		for (const scope of ["PRODUCT", "PORTFOLIO"]) {
			const input = await loadParityInput(scope);
			const priority = process.env.PAPER_PRIOR_STOP_COMPARISON === "1";
			const daily = priority || process.env.PAPER_DAILY_RISK_COMPARISON === "1";
			const protection =
				daily || process.env.PAPER_PROTECTION_COMPARISON === "1";
			const comparison =
				protection || process.env.PAPER_MARKET_COMPARISON === "1";
			const variants = [["NEXT_OPEN", "FILL_PRICE", "CURRENT_CLOSE"]];
			if (comparison)
				variants.push(["PAPER_WAKE", "FILL_PRICE", "CURRENT_CLOSE"]);
			if (protection)
				variants.push(["PAPER_WAKE", "SETTLEMENT_CLOSE", "CURRENT_CLOSE"]);
			if (daily)
				variants.push(["PAPER_WAKE", "SETTLEMENT_CLOSE", "PREVIOUS_MARK"]);
			if (priority)
				variants.push([
					"PAPER_WAKE",
					"SETTLEMENT_CLOSE",
					"PREVIOUS_MARK",
					"STOP_FIRST",
				]);
			// Les variantes ne changent que le rejeu. Une paire agent continu/repris, indépendante, par périmètre.
			console.log(scope, "agent continu et reprise");
			const agent = await runAgent(input);
			const resumed = await runAgentRecovery(input);
			for (const [
				mode,
				anchor,
				dailyMode,
				priorStopMode = "EVALUATE_ALWAYS",
			] of variants) {
				const control = protection
					? `${scope}-${mode}-${anchor}`
					: comparison
						? `${scope}-${mode}`
						: scope;
				const witness = daily ? `${control}-${dailyMode}` : control;
				const name = priority ? `${witness}-${priorStopMode}` : witness;
				const expected = manifest(
					input,
					mode,
					anchor,
					dailyMode,
					priorStopMode,
				);
				const orchestration =
					scope === "PRODUCT" ? "INDEPENDENT" : "SYNCHRONIZED";
				console.log(name, "replay");
				const replay = await runReplay(
					input,
					mode,
					anchor,
					dailyMode,
					priorStopMode,
				);

				const report = comparePaperReplayParity({
					manifest: expected,
					agent: {
						manifest: manifest(input, mode, anchor, dailyMode, priorStopMode),
						version: agentVersion,
						orchestration,
						rows: agent,
					},
					replay: {
						manifest: manifest(input, mode, anchor, dailyMode, priorStopMode),
						version: replayVersion,
						orchestration,
						rows: replay,
					},
				});
				const traceHashes = {
					agent: fingerprint(agent),
					replay: fingerprint(replay),
				};
				const diagnostic = {
					...report,
					...(dailyMode === "PREVIOUS_MARK"
						? {
								dailyOpenings: replay.flatMap((r, i) =>
									r.dailyOpening
										? [
												{
													productId: r.productId,
													closeAt: r.closeAt,
													...r.dailyOpening,
													agentPublishedPnl: agent[i].dailyPnl,
													rejection: r.rejection,
												},
											]
										: [],
								),
							}
						: {}),
					...(protection
						? {
								residuals: residuals(agent, replay),
								xrp: { agent: agent.find(isXrp), replay: replay.find(isXrp) },
							}
						: {}),
					...(comparison
						? {
								eth: {
									agent: ethProbe(input, agent),
									replay: ethProbe(input, replay),
								},
							}
						: {}),
					pairedMarkets: pairedMarkets(agent, replay),
					passive: passiveDiagnostics(agent, replay),
					diagnosticVersion: version([
						"models/paper-replay-parity.ts",
						"apps/agent/scripts/paper-parity-run.test.mjs",
					]),
					traceHashes,
				};
				console.log(
					scope,
					report.status,
					report.compared,
					report.issues,
					report.examples,
					report.first,
					report.agent,
					report.replay,
				);

				const repeated = await runReplay(
					input,
					mode,
					anchor,
					dailyMode,
					priorStopMode,
				);
				const recovery = {
					admissions: resumed.admissions,
					commits: resumed.commits,
					agent: fingerprint(resumed.rows),
					replay: fingerprint(repeated),
				};
				const reproducible =
					recovery.agent === traceHashes.agent &&
					recovery.replay === traceHashes.replay;
				if (!reproducible || !recovery.admissions || !recovery.commits) {
					diagnostic.status = "INCOMPLETE";
					diagnostic.issues.RECOVERY = 1;
				}
				if (comparison && mode === "NEXT_OPEN") {
					const baseline = JSON.parse(
						readFileSync(
							new URL(
								`docs/analysis/evidence-paper-replay-parity-2026-12-19/${scope}.json`,
								root,
							),
							"utf8",
						),
					);
					expect(traceHashes).toEqual(baseline.traceHashes);
					expect(expected.configHash).toBe(baseline.manifest.configHash);
					expect(diagnostic.eth.replay.cooldown.map((c) => c.retained)).toEqual(
						[[], ["breakout:BUY"], ["breakout:BUY"]],
					);
				}
				if (protection && anchor === "FILL_PRICE") {
					const previous = JSON.parse(
						readFileSync(
							new URL(
								`docs/analysis/evidence-paper-market-execution-2026-12-19/${scope}-${mode}.json`,
								root,
							),
							"utf8",
						),
					);
					expect(traceHashes).toEqual(previous.traceHashes);
					expect(expected.configHash).toBe(previous.manifest.configHash);
				}
				if (protection && anchor === "SETTLEMENT_CLOSE") {
					for (const r of Object.values(diagnostic.xrp))
						expect(r.settlements[0]).toMatchObject({
							price: 0.92921,
							protection: { extremePrice: 0.94203 },
						});
				}
				if (daily && dailyMode === "CURRENT_CLOSE") {
					const baseline = JSON.parse(
						readFileSync(
							new URL(
								`docs/analysis/evidence-paper-passive-protection-2026-12-19/${control}.json`,
								root,
							),
							"utf8",
						),
					);
					expect(traceHashes).toEqual(baseline.traceHashes);
					expect(expected.configHash).toBe(baseline.manifest.configHash);
				}
				if (priority && priorStopMode === "EVALUATE_ALWAYS") {
					const baseline = JSON.parse(
						readFileSync(
							new URL(
								`docs/analysis/evidence-paper-replay-daily-risk-2026-12-19/${witness}.json`,
								root,
							),
							"utf8",
						),
					);
					expect(traceHashes).toEqual(baseline.traceHashes);
					expect(expected.configHash).toBe(baseline.manifest.configHash);
				}
				if (priorStopMode === "STOP_FIRST") {
					diagnostic.priority = [agent, replay].map((rows) => {
						const stops = rows.filter((r) =>
							r.settlements.some((s) => s.reason === "PRIOR_STOP"),
						);
						return {
							count: stops.length,
							withSignals: stops.filter((r) => r.signals.length).length,
							market: stops.filter((r) => r.order?.type === "MARKET").length,
							first: stops[0],
						};
					});
					for (const proof of diagnostic.priority)
						expect
							.soft(proof)
							.toMatchObject({ count: 22, withSignals: 0, market: 22 });
					expect.soft(diagnostic.status).toBe("MATCH");
				}
				save(name, diagnostic);
				save(`${name}-recovery`, { ...recovery, reproducible });
				expect.soft(reproducible).toBe(true);
				expect.soft(recovery.admissions).toBeGreaterThan(0);
				expect.soft(recovery.commits).toBeGreaterThan(0);
				expect.soft(report.compared).toBe(19196);
				expect.soft(diagnostic.status).not.toBe("INCOMPLETE");
			}
		}
	},
	1800000,
);
