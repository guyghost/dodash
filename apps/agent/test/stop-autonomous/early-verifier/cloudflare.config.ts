import { defineConfig, exports } from "cf/config";

// Standalone: only this config and the fixed role's prebundle are staged.
const modes = [
	"verify-command",
	"verify-remote",
	"verify-calendar",
	"verify-pilot",
	"verify-artifact",
	"verify-numeric-parity",
	"verify-watch",
	"verify-budget",
	"verify-observer",
];
export default defineConfig(({ mode }) => {
	if (typeof mode !== "string" || !modes.includes(mode))
		throw Error("INVALID_PROFILE");
	return {
		worker: {
			name: `dodash-paper-${mode}`,
			entrypoint: `${mode}.mjs`,
			compatibilityDate: "2026-12-22",
			compatibilityFlags: [],
			workersDev: false,
			previewUrls: false,
			triggers: [],
			env: {},
			exports: { VerifierService: exports.worker({}) },
		},
	};
});
