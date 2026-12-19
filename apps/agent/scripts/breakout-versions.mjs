import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const root = new URL("../../../", import.meta.url);
export function breakoutVersions(study) {
	const common = [
		"packages/backtest/scripts/parity-config.ts",
		"packages/backtest/scripts/parity-input.ts",
		"packages/backtest/scripts/parity-indicators.ts",
		"packages/backtest/scripts/parity-indicators.pl",
		...(study === "holdout"
			? ["packages/backtest/scripts/breakout-holdout-input.ts"]
			: []),
		...(study === "short"
			? ["models/paper-short-entry.ts", "packages/allocator/src/allocator.ts"]
			: []),
		"packages/paper-execution/src/index.ts",
		"packages/risk/src/risk.ts",
		"models/paper-signal-policy.ts",
		"models/paper-breakout-regime.ts",
		"models/paper-position-protection.ts",
		"models/paper-break-even.ts",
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
			"packages/backtest/scripts/parity-leader.ts",
			"packages/backtest/scripts/parity-replay.ts",
			"packages/backtest/src/replay.ts",
			"packages/backtest/src/passive-replay.ts",
		]),
		analysis: hash([
			...(study === "holdout" ? ["models/paper-breakout-holdout.ts"] : []),
			"models/paper-replay-parity.ts",
			"apps/agent/scripts/breakout-arms.mjs",
			"apps/agent/scripts/breakout-stats.mjs",
			"apps/agent/scripts/breakout-versions.mjs",
			study === "break-even"
				? "apps/agent/scripts/paper-break-even.test.mjs"
				: `apps/agent/scripts/paper-breakout-${study}.test.mjs`,
		]),
	};
}
