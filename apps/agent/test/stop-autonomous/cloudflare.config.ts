import { bindings, defineConfig, defineContainer, exports } from "cf/config";

const name = "dodash-paper-autonomous";
export default defineConfig(({ mode }) => {
	if (mode !== "dormant" && mode !== "rollback") throw Error("INVALID_PROFILE");
	const reference = process.env.PAPER_AUTONOMOUS_IMAGE;
	if (
		!reference ||
		!/^registry\.cloudflare\.com\/[a-f0-9]{32}\/dodash-paper-autonomous@sha256:(?!0{64})[a-f0-9]{64}$/.test(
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
	return {
		worker: {
			name,
			entrypoint: mode === "rollback" ? "rollback.mjs" : "dormant.mjs",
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
				...(mode === "dormant"
					? {
							VERSION: bindings.versionMetadata(),
							IMAGE: bindings.json(reference.slice(reference.indexOf("@") + 1)),
						}
					: {}),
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
