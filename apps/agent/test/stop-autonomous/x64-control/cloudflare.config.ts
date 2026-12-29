import { bindings, defineConfig, exports, triggers } from "cf/config";

const owner = "dodash-paper-early-x64";
const name = `${owner}-control`;
export default defineConfig(({ mode }) => {
	if (mode !== "x64-control" && mode !== "x64-control-rest")
		throw Error("INVALID_PROFILE");
	const active = mode === "x64-control";
	const raw = process.env.PAPER_AUTONOMOUS_PROBE_AT;
	const at = Number(raw);
	if (
		active &&
		(!raw ||
			!/^\d{13}$/.test(raw) ||
			at % 60000 !== 0 ||
			at < Date.UTC(2026, 11, 29) ||
			at > Date.UTC(2027, 0, 2, 20, 30))
	)
		throw Error("INVALID_PROBE_TIME");
	const d = new Date(at);
	// Cron has no year field. The control checks the exact UTC minute in PROBE_AT.
	const schedule = `${d.getUTCMinutes()} ${d.getUTCHours()} ${d.getUTCDate()} ${d.getUTCMonth() + 1} *`;
	return {
		worker: {
			name,
			entrypoint: `${mode}.mjs`,
			compatibilityDate: "2026-12-22",
			compatibilityFlags: ["nodejs_compat"],
			workersDev: false,
			previewUrls: false,
			...(active
				? { observability: { enabled: true, headSamplingRate: 1 } }
				: {}),
			triggers: active ? [triggers.scheduled({ schedule })] : [],
			env: {
				CONTROL: bindings.durableObject({
					worker: name,
					exportName: "EarlyControl",
				}),
				VERSION: bindings.versionMetadata(),
				...(active
					? {
							OWNER: bindings.worker({
								worker: owner,
								exportName: "EarlyService",
							}),
							PROBE_AT: bindings.json(at),
						}
					: {}),
			},
			exports: {
				EarlyControl: exports.durableObject({ storage: "sqlite" }),
				...(active ? { ControlService: exports.worker({}) } : {}),
			},
		},
	};
});
