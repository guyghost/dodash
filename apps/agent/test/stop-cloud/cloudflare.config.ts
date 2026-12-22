import { bindings, defineConfig, exports } from "cf/config";

// A separate dormant Worker: no probe mode, public route, market or agent binding.
const name = "dodash-paper-stop-cloud";
export default defineConfig(() => ({
	worker: {
		name,
		entrypoint: "worker.ts",
		compatibilityFlags: ["nodejs_compat"],
		compatibilityDate: "2026-08-18",
		workersDev: false,
		previewUrls: false,
		env: {
			STOP_CLOUD: bindings.durableObject({
				worker: name,
				exportName: "StopCloud",
			}),
		},
		exports: { StopCloud: exports.durableObject({ storage: "sqlite" }) },
	},
}));
