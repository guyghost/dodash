import { bindings, defineConfig, exports } from "cf/config";

// C2 is never an environment of the agent, the January collector or the future pilot.
const name = "dodash-paper-abc-lab";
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
			LAB: bindings.durableObject({ worker: name, exportName: "AbcLab" }),
		},
		exports: { AbcLab: exports.durableObject({ storage: "sqlite" }) },
	},
}));
