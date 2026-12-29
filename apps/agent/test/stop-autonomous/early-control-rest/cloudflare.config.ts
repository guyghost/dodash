import { bindings, defineConfig, exports } from "cf/config";

const name = "dodash-paper-autonomous-control";
export default defineConfig(({ mode }) => {
	if (mode !== "early-control-rest") throw Error("INVALID_PROFILE");
	return {
		worker: {
			name,
			entrypoint: "early-control-rest.mjs",
			compatibilityDate: "2026-12-22",
			compatibilityFlags: ["nodejs_compat"],
			workersDev: false,
			previewUrls: false,
			triggers: [],
			env: {
				SUPERVISOR: bindings.durableObject({
					worker: name,
					exportName: "EarlySupervisor",
				}),
				CONTROL: bindings.durableObject({
					worker: name,
					exportName: "EarlyControl",
				}),
			},
			exports: {
				ControlService: exports.worker({}),
				EarlySupervisor: exports.durableObject({ storage: "sqlite" }),
				EarlyControl: exports.durableObject({ storage: "sqlite" }),
			},
		},
	};
});
