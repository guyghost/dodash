import {
	bindings,
	defineConfig,
	defineContainer,
	exports,
	triggers,
} from "cf/config";

// Dedicated prebuilt test profile. The release CLI and both inert profiles
// deliberately have no way to select this entry point.
const name = "dodash-paper-autonomous";
const image =
	"sha256:76f0ba6d86be08f5d80e837bb1e1fb140c78bf381470ef2b1e45588830a3bdaa";
export default defineConfig(({ mode }) => {
	if (mode !== "qualification") throw Error("INVALID_PROFILE");
	const reference = process.env.PAPER_AUTONOMOUS_IMAGE;
	if (
		!reference ||
		!/^registry\.cloudflare\.com\/[a-f0-9]{32}\//.test(reference) ||
		reference !==
			`registry.cloudflare.com/${reference.split("/")[1]}/${name}@${image}`
	)
		throw Error("INVALID_IMAGE");
	const raw = process.env.PAPER_AUTONOMOUS_PROBE_AT;
	const at = Number(raw),
		date = new Date(at);
	if (
		!raw ||
		!/^\d{13}$/.test(raw) ||
		at % 60000 !== 0 ||
		at < Date.UTC(2026, 11, 27) ||
		at >= Date.UTC(2026, 11, 31)
	)
		throw Error("INVALID_PROBE_TIME");
	const schedule = `${date.getUTCMinutes()} ${date.getUTCHours()} ${date.getUTCDate()} 12 *`;
	const application = defineContainer({
		name,
		schedulingPolicy: "durable-object",
		images: { base: { reference } },
		ssh: { enabled: false },
	});
	return {
		worker: {
			name,
			entrypoint: "qualification.mjs",
			compatibilityDate: "2026-12-22",
			compatibilityFlags: ["nodejs_compat"],
			workersDev: false,
			previewUrls: false,
			// Confirm the supervisor's verdict independently of the SQLite write.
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
