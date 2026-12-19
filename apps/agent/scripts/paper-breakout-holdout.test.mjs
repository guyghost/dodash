// P1.1b: opt-in, offline. The clock and the window cannot be overridden by CLI arguments.
import { createHash } from "node:crypto";
import {
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import {
	resolvePaperBreakoutHoldout as decide,
	BREAKOUT_HOLDOUT as window,
} from "@dodash/models";
import { expect, test, vi } from "vitest";
import { loadHoldoutInput } from "../../../packages/backtest/scripts/breakout-holdout-input.ts";
import { captureHoldout } from "../../../packages/backtest/scripts/collect-breakout-holdout.ts";
import { compareBreakoutArms } from "./breakout-arms.mjs";

vi.mock("agents", () => ({ Agent: class {} }));
const root = new URL("../../../", import.meta.url);
function versions() {
	const common = [
		"packages/backtest/scripts/parity-input.ts",
		"packages/backtest/scripts/parity-indicators.ts",
		"packages/backtest/scripts/parity-indicators.pl",
		"packages/backtest/scripts/breakout-holdout-input.ts",
		"packages/paper-execution/src/index.ts",
		"packages/risk/src/risk.ts",
		"models/paper-signal-policy.ts",
		"models/paper-position-protection.ts",
		"models/daily-risk.ts",
		"models/paper-valuation.ts",
		"models/paper-passive-order.ts",
		"models/paper-passive-runtime.ts",
		"models/multi-product-portfolio.machine.ts",
		"packages/strategies/src/breakout.ts",
		"packages/strategies/src/ema-cross.ts",
		"packages/strategies/src/rsi-reversion.ts",
		"packages/strategies/src/target-notional.ts",
		"packages/strategies/src/confidence-calibration.ts",
	];
	const hash = (paths) => {
		const h = createHash("sha256");
		for (const path of paths)
			h.update(path).update(readFileSync(new URL(path, root)));
		return h.digest("hex");
	};
	return {
		agent: hash([
			...common,
			"apps/agent/scripts/parity-agent.ts",
			"apps/agent/src/strategy-registry.ts",
			"apps/agent/src/interpreter.ts",
			"apps/agent/src/trading-agent.ts",
			"apps/agent/src/passive-store.ts",
			"apps/agent/src/paper-order-store.ts",
		]),
		replay: hash([
			...common,
			"models/paper-market-execution.ts",
			"models/paper-replay-daily-risk.ts",
			"models/paper-replay-prior-stop.ts",
			"models/paper-passive-protection.ts",
			"packages/backtest/scripts/parity-replay.ts",
			"packages/backtest/src/replay.ts",
			"packages/backtest/src/passive-replay.ts",
		]),
		analysis: hash([
			"models/paper-breakout-holdout.ts",
			"models/paper-replay-parity.ts",
			"apps/agent/scripts/breakout-arms.mjs",
			"apps/agent/scripts/breakout-stats.mjs",
			"apps/agent/scripts/paper-breakout-holdout.test.mjs",
		]),
	};
}
async function evaluate(directory) {
	const asOf = Date.now();
	if (decide({ asOf }) === "WAITING") return { status: "WAITING" };
	let stage = "ARCHIVE";
	try {
		const input = await loadHoldoutInput(directory);
		stage = "REPLAY";
		const series = input.candles[input.products[0]];
		const manifest = {
			scope: input.scope,
			products: input.products,
			firstClose: series[input.warmup].start + input.intervalMs,
			count: series.length - input.warmup,
			intervalMs: input.intervalMs,
			initialCapital: input.initialCapital,
			datasetHash: input.datasetHash,
			configHash: input.configHash,
			convention: input.policy.passiveExecution,
			portfolioRisk: input.portfolioRisk,
			market: { agent: "PAPER_WAKE", replay: "PAPER_WAKE", wakeOffsetMs: 1 },
			passiveAnchor: { agent: "SETTLEMENT_CLOSE", replay: "SETTLEMENT_CLOSE" },
			dailyRisk: { agent: "PREVIOUS_MARK", replay: "PREVIOUS_MARK" },
			priorStop: { agent: "STOP_FIRST", replay: "STOP_FIRST" },
		};
		const protocol = { manifest, versions: versions() };
		const arms = await compareBreakoutArms(input, protocol, {
			prospective: true,
		});
		const status = decide({
			asOf,
			grid: manifest,
			reference: arms.A0_5M_LIVE,
			candidate: arms.A0_5M_NO_BRK,
		});
		return { status, ...protocol, arms };
	} catch (error) {
		if (stage === "REPLAY") console.error("Holdout replay failed", error);
		return { status: "INVALID", stage };
	}
}
const directory = process.env.PAPER_HOLDOUT_ARCHIVE;
const output = process.env.PAPER_HOLDOUT_REPORT;
test.skipIf(!directory && !output)(
	"P1.1b — manual offline holdout",
	async () => {
		if (!directory || !output) throw Error("INPUT");
		const result = await evaluate(directory);
		console.log("P1.1b", result.status);
		if (result.status === "WAITING") return;
		if (result.stage === "ARCHIVE") throw Error("INVALID_ARCHIVE");
		const parent = realpathSync(dirname(output));
		if (
			parent.split(sep).some((part) => part.startsWith("evidence-paper-")) ||
			parent === realpathSync(directory)
		)
			throw Error("OUTPUT");
		writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`, {
			flag: "wx",
		});
		expect(result.status, result.stage).not.toBe("INVALID");
	},
	300000,
);

test("V1 — window guard precedes archive access; a missing archive is invalid after close", async () => {
	const clock = vi.spyOn(Date, "now");
	try {
		clock.mockReturnValue(window.endAt - 1);
		expect(await evaluate(null)).toEqual({ status: "WAITING" });
		clock.mockReturnValue(window.endAt);
		expect(await evaluate(null)).toEqual({
			status: "INVALID",
			stage: "ARCHIVE",
		});
	} finally {
		clock.mockRestore();
	}
});

// Exercise the complete pipeline on a disposable, shifted P0 fixture. Never export its metrics.
test.skipIf(process.env.PAPER_HOLDOUT_SMOKE !== "1")(
	"V2 — synthetic full window, two arms, repeated agent and replay",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "dodash-smoke-"));
		const fixture = join(tmp, "fixture");
		const { products } = JSON.parse(
			readFileSync(
				new URL(
					"docs/analysis/evidence-paper-optimization-2026-12-15/candles-5m.json",
					root,
				),
				"utf8",
			),
		);
		const fetcher = async (_url, init) => {
			const { coin } = JSON.parse(init.body).req;
			return Response.json(
				products[`${coin}-USD`]
					.slice(0, window.warmup + window.count)
					.map((c, i) => {
						const t = window.archiveStart + i * window.intervalMs;
						return {
							s: coin,
							i: "5m",
							t,
							T: t + window.intervalMs - 1,
							o: String(c.open),
							h: String(c.high),
							l: String(c.low),
							c: String(c.close),
							v: String(c.volume),
						};
					}),
			);
		};
		try {
			const clock = vi.spyOn(Date, "now").mockReturnValue(window.endAt);
			try {
				await captureHoldout(fixture, fetcher);
				const result = await evaluate(fixture);
				expect(result.status).not.toBe("INVALID");
				for (const arm of Object.values(result.arms)) {
					expect(arm.compared).toBe(18432);
					expect(arm.parity).toBe("MATCH");
					expect(arm.repeated).toEqual(arm.traceHashes);
				}
			} finally {
				clock.mockRestore();
			}
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	300000,
);
