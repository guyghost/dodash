import { BREAKOUT_CONFIGS, BREAKOUT_HOLDOUT as grid } from "@dodash/models";
import { createHoldoutArchive } from "./holdout-archive.js";

export { encode, endpoint } from "./holdout-archive.js";
export const dataFile = "holdout-5m.json";
export const manifestFile = "holdout-manifest.json";

export const {
	requireClosedWindow,
	validateSnapshot,
	holdoutManifest,
	captureHoldout,
	loadHoldoutInput,
} = createHoldoutArchive({
	protocol: "P1.1b",
	grid,
	dataFile,
	manifestFile,
	configHashes: BREAKOUT_CONFIGS,
	referenceHash: BREAKOUT_CONFIGS.A0_5M_LIVE,
});
