// Shared offline A0 arms. No runtime configuration, no signal post-filtering.
import { createHash } from "node:crypto";
import { BREAKOUT_CONFIGS, comparePaperReplayParity } from "@dodash/models";
import { createStrategyRegistry } from "@dodash/strategies";
import { expect } from "vitest";
import { runReplay } from "../../../packages/backtest/scripts/parity-replay.ts";
import { stats } from "./breakout-stats.mjs";
import { runAgent } from "./parity-agent.ts";

export function fingerprint(rows) {
	const hash = createHash("sha256");
	for (const row of rows) hash.update(JSON.stringify(row)).update("\n");
	return hash.digest("hex");
}
function variants(input) {
	expect(input.strategies.ids).toEqual([
		"breakout",
		"ema-cross",
		"rsi-reversion",
	]);
	const subset = createStrategyRegistry(
		input.strategies.ids
			.filter((id) => id !== "breakout")
			.map((id) => input.strategies.get(id)),
	);
	if (!subset.ok) throw Error(subset.error.code);
	const configHash = createHash("sha256")
		.update(
			JSON.stringify({ base: input.configHash, strategyIds: subset.value.ids }),
		)
		.digest("hex");
	expect(input.configHash).toBe(BREAKOUT_CONFIGS.A0_5M_LIVE);
	expect(configHash).toBe(BREAKOUT_CONFIGS.A0_5M_NO_BRK);
	return {
		A0_5M_LIVE: input,
		A0_5M_NO_BRK: { ...input, strategies: subset.value, configHash },
	};
}
export const replayMirror = (arm) =>
	runReplay(
		arm,
		"PAPER_WAKE",
		"SETTLEMENT_CLOSE",
		"PREVIOUS_MARK",
		"STOP_FIRST",
	);
export async function compareBreakoutArms(
	input,
	protocol,
	{ prospective = false } = {},
) {
	const arms = {};
	for (const [name, arm] of Object.entries(variants(input))) {
		const { strategies, configHash } = arm;
		const manifest = { ...protocol.manifest, configHash };
		const agent = await runAgent(arm);
		const replay = await replayMirror(arm);
		const { result, traceHashes } = compareTraces(
			manifest,
			protocol.versions,
			agent,
			replay,
		);
		if (!prospective) {
			expect(result.status, JSON.stringify(result.first)).toBe("MATCH");
			expect(result.compared).toBe(19196);
			if (arm === input) expect(traceHashes).toEqual(protocol.traceHashes);
		}
		for (const rows of [agent, replay])
			expect(
				[
					...new Set(rows.flatMap((r) => r.signals.map((s) => s.strategyId))),
				].sort(),
			).toEqual(strategies.ids);
		arms[name] = summarizeArm(arm, replay, result, traceHashes, prospective);
		if (prospective)
			Object.assign(arms[name], {
				datasetHash: arm.datasetHash,
				issues: result.issues,
				first: result.first,
				repeated: {
					agent: fingerprint(await runAgent(arm)),
					replay: fingerprint(await replayMirror(arm)),
				},
			});
	}
	return arms;
}

export function summarizeArm(
	arm,
	replay,
	result,
	traceHashes,
	prospective = false,
) {
	const { strategies, configHash, products } = arm;
	const portfolio = stats(arm, replay, products, prospective);
	if (result.status === "MATCH") {
		expect(portfolio.pnl).toBeCloseTo(result.agent.pnl, 7);
		expect(portfolio.fees).toBeCloseTo(result.agent.fees, 7);
		if (!prospective) expect(portfolio.closed * 2).toBe(result.agent.filled);
	}
	const byProduct = Object.fromEntries(
		products.map((id) => [
			id,
			stats(
				arm,
				replay.filter((r) => r.productId === id),
				[id],
				prospective,
			),
		]),
	);
	expect(
		Object.values(byProduct).reduce((total, x) => total + x.pnl, 0),
	).toBeCloseTo(portfolio.pnl, 7);
	return {
		ids: strategies.ids,
		configHash,
		traceHashes,
		parity: result.status,
		compared: result.compared,
		orders: result.agent,
		portfolio,
		byProduct,
	};
}

export function compareTraces(manifest, versions, agent, replay) {
	const trace = (rows, version) => ({
		rows,
		manifest,
		orchestration: "SYNCHRONIZED",
		version,
	});
	const result = comparePaperReplayParity({
		manifest,
		agent: trace(agent, versions.agent),
		replay: trace(replay, versions.replay),
	});
	const traceHashes = {
		agent: fingerprint(agent),
		replay: fingerprint(replay),
	};
	return { result, traceHashes };
}
