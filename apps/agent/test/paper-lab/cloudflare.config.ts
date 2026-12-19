import { bindings, defineConfig, exports } from "cf/config";

// A standalone build: never fall back to the agent or its paper environment.
const name = "dodash-paper-lab";
export default defineConfig({
	worker: {
		name,
		entrypoint: "worker.ts",
		compatibilityFlags: ["nodejs_compat"],
		compatibilityDate: "2026-08-18",
		workersDev: true,
		previewUrls: false,
		env: {
			VERSION: bindings.versionMetadata(),
			ARCHIVE: bindings.r2({ name: "dodash-paper-holdouts-2027" }),
			LAB: bindings.durableObject({ worker: name, exportName: "PaperLab" }),
		},
		exports: { PaperLab: exports.durableObject({ storage: "sqlite" }) },
	},
});
