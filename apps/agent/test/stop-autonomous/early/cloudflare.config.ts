import { bindings, defineConfig, defineContainer, exports } from "cf/config";

const name = "dodash-paper-autonomous";
export default defineConfig(({ mode }) => {
	if (mode !== "early") throw Error("INVALID_PROFILE");
	const reference = process.env.PAPER_AUTONOMOUS_IMAGE;
	if (
		!reference ||
		!/^registry\.cloudflare\.com\/[a-f0-9]{32}\/dodash-paper-autonomous@sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f$/.test(
			reference,
		)
	)
		throw Error("INVALID_IMAGE");
	const raw = process.env.PAPER_AUTONOMOUS_PROBE_AT;
	const at = Number(raw);
	if (
		!raw ||
		!/^\d{13}$/.test(raw) ||
		!Number.isSafeInteger(at) ||
		at % 60000 !== 0 ||
		at < Date.UTC(2026, 11, 28, 22) ||
		at > Date.UTC(2027, 0, 2, 21, 30)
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
			entrypoint: "early.mjs",
			compatibilityDate: "2026-12-22",
			compatibilityFlags: ["nodejs_compat"],
			workersDev: false,
			previewUrls: false,
			triggers: [],
			env: {
				OWNER: bindings.durableObject({
					worker: name,
					exportName: "AutonomousOwner",
				}),
				VERSION: bindings.versionMetadata(),
				IMAGE: bindings.json(reference.slice(reference.indexOf("@") + 1)),
				PROBE_AT: bindings.json(at),
			},
			exports: {
				AutonomousOwner: exports.durableObject({
					storage: "sqlite",
					container: application,
				}),
				EarlyService: exports.worker({}),
			},
		},
		containers: [application],
	};
});
