/** Capture manuelle uniquement : bun packages/backtest/scripts/collect-breakout-holdout.ts <nouveau-dossier> */
import { pathToFileURL } from "node:url";
import { BREAKOUT_HOLDOUT as grid } from "@dodash/models";
import { captureHoldout } from "./breakout-holdout-input.js";

export { captureHoldout };

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	if (process.argv.length !== 3 || !process.argv[2]?.trim())
		throw new Error("INPUT");
	if (Date.now() < grid.endAt) console.log("P1.1b WAITING");
	else console.log(await captureHoldout(process.argv[2], fetch));
}
