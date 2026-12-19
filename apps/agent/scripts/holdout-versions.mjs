import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { breakoutVersions } from "./breakout-versions.mjs";

const root = new URL("../../../", import.meta.url);
export function holdoutVersions(study) {
	const abc = study === "abc";
	const versions = breakoutVersions(abc ? "short" : "holdout");
	const hash = createHash("sha256").update(versions.analysis);
	const sources = [
		"apps/agent/scripts/holdout-versions.mjs",
		"packages/backtest/scripts/holdout-archive.ts",
		"packages/backtest/scripts/holdout-proof.ts",
		...(abc
			? [
					"packages/backtest/scripts/abc-holdout-input.ts",
					"packages/backtest/scripts/collect-abc-holdout.ts",
					"models/paper-abc-holdout.json",
					"models/paper-abc-holdout.ts",
					"apps/agent/scripts/paper-abc-sandbox.mjs",
					"apps/agent/scripts/paper-abc-report.mjs",
					"apps/agent/scripts/paper-abc-holdout.test.mjs",
				]
			: ["packages/backtest/scripts/collect-breakout-holdout.ts"]),
	];
	for (const path of sources)
		hash.update(path).update(readFileSync(new URL(path, root)));
	return { ...versions, analysis: hash.digest("hex") };
}
