import { createHoldoutArchive } from "./holdout-archive.js";
import { proofFor } from "./holdout-proof.js";

export { encode, endpoint } from "./holdout-archive.js";

const format = proofFor("BREAKOUT", false);
export const { dataFile, manifestFile } = format;
export const {
	requireClosedWindow,
	validateSnapshot,
	holdoutManifest,
	captureHoldout,
	loadHoldoutInput,
} = createHoldoutArchive(format);
