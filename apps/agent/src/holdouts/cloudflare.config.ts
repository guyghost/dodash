import { bindings, defineConfig, exports, triggers } from "cf/config";

const name = "dodash-paper-holdouts";
// No HTTP entrypoint, preview or agent binding. Explicit opt-in for January.
export default defineConfig(({ mode }) => ({
	worker: {
		name,
		entrypoint: "worker.ts",
		compatibilityDate: "2026-08-18",
		compatibilityFlags: ["nodejs_compat"],
		workersDev: false,
		previewUrls: false,
		observability: { enabled: true, headSamplingRate: 1 },
		triggers:
			mode === "january"
				? [triggers.scheduled({ schedule: "*/5 0-16 5,22 1 *" })]
				: [],
		env: {
			ARCHIVE: bindings.r2({ name: "dodash-paper-holdouts-2027" }),
			CONTROL: bindings.durableObject({
				worker: name,
				exportName: "HoldoutControlRoom",
			}),
		},
		exports: {
			HoldoutControlRoom: exports.durableObject({ storage: "sqlite" }),
		},
	},
}));
