/** Capture manuelle uniquement : bun packages/backtest/scripts/collect-abc-holdout.ts <nouveau-dossier> */
import { pathToFileURL } from "node:url";
import { ABC_HOLDOUT as grid } from "@dodash/models";
import { captureAbcHoldout } from "./abc-holdout-input.js";

export { captureAbcHoldout };

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	if (process.argv.length !== 3 || !process.argv[2]?.trim())
		throw new Error("INPUT");
	if (Date.now() < grid.endAt) console.log("P1.6 WAITING");
	else console.log(await captureAbcHoldout(process.argv[2], fetch));
}
