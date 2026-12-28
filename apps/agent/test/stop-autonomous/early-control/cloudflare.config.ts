import { bindings, defineConfig, exports, triggers } from "cf/config";

// Standalone control artifact. Cron has no year field: the Worker fences the
// exact year, minute and first durable claim before the owner can be called.
const name = "dodash-paper-autonomous-control";
export default defineConfig(({ mode }) => {
	if (mode !== "early-control") throw Error("INVALID_PROFILE");
	const raw = process.env.PAPER_AUTONOMOUS_PROBE_AT;
	const at = Number(raw);
	if (
		!raw ||
		!/^\d{13}$/.test(raw) ||
		at < Date.UTC(2026, 11, 28, 22) ||
		at > Date.UTC(2027, 0, 2, 21, 30) ||
		at % 60000 !== 0
	)
		throw Error("INVALID_PROBE_TIME");
	const d = new Date(at);
	const schedule = `${d.getUTCMinutes()} ${d.getUTCHours()} ${d.getUTCDate()} ${d.getUTCMonth() + 1} *`;
	return {
		worker: {
			name,
			entrypoint: "early-control.mjs",
			compatibilityDate: "2026-12-22",
			compatibilityFlags: ["nodejs_compat"],
			workersDev: false,
			previewUrls: false,
			observability: { enabled: true, headSamplingRate: 1 },
			triggers: [triggers.scheduled({ schedule })],
			env: {
				PROBE_AT: bindings.json(at),
				VERSION: bindings.versionMetadata(),
				OWNER: bindings.worker({
					worker: "dodash-paper-autonomous",
					exportName: "EarlyService",
				}),
				MAILBOX: bindings.r2({ name: "dodash-paper-early-control" }),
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
