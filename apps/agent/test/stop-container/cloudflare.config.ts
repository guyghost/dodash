import {
	bindings,
	defineConfig,
	defineContainer,
	exports,
	triggers,
} from "cf/config";

const name = "dodash-paper-stop-container";
export default defineConfig(({ mode }) => {
	const reference = process.env.STOP_PROBE_IMAGE;
	if (
		!reference ||
		!/^registry\.cloudflare\.com\/[a-f0-9]{32}\/dodash-paper-stop-container(?:@sha256:[a-f0-9]{64}|:p21j-[a-f0-9]{7,64})$/.test(
			reference,
		)
	)
		throw Error("INVALID_IMAGE");
	const application = defineContainer({
		name,
		image: { reference },
		instanceType: "standard-2",
		maxInstances: 1,
		ssh: { enabled: false },
	});
	const reconcile = mode === "reconcile";
	const interlock = mode === "interlock";
	const delayed = interlock || mode === "restore-wake";

	const restore = delayed || mode === "restore" || mode === "restore-dormant";
	if (restore && !reference.includes("@sha256:")) throw Error("PIN_REQUIRED");
	if (reconcile && !reference.includes("@sha256:")) throw Error("PIN_REQUIRED");
	const armed = reconcile || delayed || mode === "parity" || mode === "restore";
	const stamp = process.env.STOP_PROBE_AT;
	const date = new Date(Number(stamp));
	const day = reconcile
		? date.getUTCDate()
		: interlock
			? 25
			: delayed
				? 24
				: 23;
	if (
		armed &&
		(!stamp ||
			!/^\d{13}$/.test(stamp) ||
			Number(stamp) % 60000 !== 0 ||
			date.getUTCFullYear() !== 2026 ||
			date.getUTCMonth() !== 11 ||
			(reconcile && day !== 25 && day !== 26) ||
			date.getUTCDate() !== day)
	)
		throw Error("INVALID_PROBE_TIME");
	return {
		worker: {
			name,
			entrypoint: reconcile
				? "reconcile-worker.ts"
				: restore
					? "restore-worker.ts"
					: "worker.ts",
			compatibilityDate: "2026-12-22",
			compatibilityFlags: ["nodejs_compat"],
			workersDev: false,
			previewUrls: false,
			observability: { enabled: true, headSamplingRate: 1 },
			triggers: armed
				? [
						triggers.scheduled({
							schedule: `${date.getUTCMinutes()} ${date.getUTCHours()} ${day} 12 *`,
						}),
					]
				: [],
			env: {
				PROBE: bindings.durableObject({
					worker: name,
					exportName: "ContainerProbe",
				}),
				...(delayed
					? { PROBE_WAKE: bindings.json(interlock ? "INTERLOCK" : "DELAYED") }
					: {}),
				...(armed ? { PROBE_AT: bindings.json(String(stamp)) } : {}),
			},
			exports: {
				ContainerProbe: exports.durableObject({
					storage: "sqlite",
					container: application,
				}),
			},
		},
		containers: [application],
	};
});
