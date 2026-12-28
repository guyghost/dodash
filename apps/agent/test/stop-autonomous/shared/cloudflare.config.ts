import {
	bindings,
	defineConfig,
	defineContainer,
	exports,
	triggers,
} from "cf/config";

// Standalone prebundled probe only. Preserve the existing namespace and image;
// the probe never starts the container. Neither inert entry point selects it.
const name = "dodash-paper-autonomous";
const image =
	"sha256:76f0ba6d86be08f5d80e837bb1e1fb140c78bf381470ef2b1e45588830a3bdaa";
export default defineConfig(({ mode }) => {
	if (mode !== "shared") throw Error("INVALID_PROFILE");
	const reference = process.env.PAPER_AUTONOMOUS_IMAGE;
	if (
		!reference ||
		!/^registry\.cloudflare\.com\/[a-f0-9]{32}\//.test(reference) ||
		reference !==
			`registry.cloudflare.com/${reference.split("/")[1]}/${name}@${image}`
	)
		throw Error("INVALID_IMAGE");
	const raw = process.env.PAPER_AUTONOMOUS_PROBE_AT;
	const at = Number(raw);
	// PROBE_AT remains the five-minute close D, not the wake or dispatch.
	// This isolated config is checked against sharedProbeSchedule after compilation.
	if (
		!raw ||
		!/^\d{13}$/.test(raw) ||
		at < Date.UTC(2026, 11, 28) ||
		at >= Date.UTC(2026, 11, 31) ||
		at % 300000 !== 0 ||
		at % 86400000 < 600000
	)
		throw Error("INVALID_PROBE_TIME");
	const wake = new Date(at - 60000);
	const schedule = `${wake.getUTCMinutes()} ${wake.getUTCHours()} ${wake.getUTCDate()} 12 *`;
	const application = defineContainer({
		name,
		schedulingPolicy: "durable-object",
		images: { base: { reference } },
		ssh: { enabled: false },
	});
	return {
		worker: {
			name,
			entrypoint: "shared.mjs",
			compatibilityDate: "2026-12-22",
			compatibilityFlags: ["nodejs_compat"],
			workersDev: false,
			previewUrls: false,
			observability: { enabled: true, headSamplingRate: 1 },
			triggers: [triggers.scheduled({ schedule })],
			env: {
				OWNER: bindings.durableObject({
					worker: name,
					exportName: "AutonomousOwner",
				}),
				VERSION: bindings.versionMetadata(),
				IMAGE: bindings.json(image),
				PROBE_AT: bindings.json(at),
			},
			exports: {
				AutonomousOwner: exports.durableObject({
					storage: "sqlite",
					container: application,
				}),
			},
		},
		containers: [application],
	};
});
