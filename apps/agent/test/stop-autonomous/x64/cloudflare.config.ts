import { bindings, defineConfig, defineContainer, exports } from "cf/config";

const name = "dodash-paper-early-x64";
const image =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";

export default defineConfig(({ mode }) => {
	if (mode !== "x64" && mode !== "x64-rest") throw Error("INVALID_PROFILE");
	const reference = process.env.PAPER_AUTONOMOUS_IMAGE;
	if (
		!reference ||
		!/^registry\.cloudflare\.com\/[a-f0-9]{32}\/dodash-paper-autonomous@/.test(
			reference,
		) ||
		reference.slice(reference.indexOf("@") + 1) !== image
	)
		throw Error("INVALID_IMAGE");
	const active = mode === "x64";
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
	const application = defineContainer({
		name,
		schedulingPolicy: "durable-object",
		images: { base: { reference } },
		ssh: { enabled: false },
	});
	return {
		worker: {
			name,
			entrypoint: `${mode}.mjs`,
			compatibilityDate: "2026-12-22",
			compatibilityFlags: ["nodejs_compat"],
			workersDev: false,
			previewUrls: false,
			triggers: [],
			// Capture only technical port counters; live tail requires Workers logs.
			...(active
				? { observability: { enabled: true, headSamplingRate: 1 } }
				: {}),
			env: {
				OWNER: bindings.durableObject({
					worker: name,
					exportName: "AutonomousOwner",
				}),
				IMAGE: bindings.json(image),
				VERSION: bindings.versionMetadata(),
				...(active ? { PROBE_AT: bindings.json(at) } : {}),
			},
			exports: {
				AutonomousOwner: exports.durableObject({
					storage: "sqlite",
					container: application,
				}),
				...(active ? { EarlyService: exports.worker({}) } : {}),
			},
		},
		containers: [application],
	};
});
