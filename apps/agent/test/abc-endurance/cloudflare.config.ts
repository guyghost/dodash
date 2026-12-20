import { bindings, defineConfig, exports } from "cf/config";

const name = "dodash-paper-abc-endurance";
// Only an explicit probe build exposes authenticated, short-lived verification.
export default defineConfig(({ mode }) => ({
	worker: {
		name,
		entrypoint: "worker.ts",
		compatibilityFlags: ["nodejs_compat"],
		compatibilityDate: "2026-08-18",
		workersDev: mode === "probe",
		previewUrls: false,
		observability: { enabled: true, headSamplingRate: 1 },
		env: {
			VERSION: bindings.versionMetadata(),
			LAB: bindings.durableObject({ worker: name, exportName: "AbcEndurance" }),
		},
		exports: { AbcEndurance: exports.durableObject({ storage: "sqlite" }) },
	},
}));
