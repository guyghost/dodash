import { expect, it } from "vitest";
import config from "./early-control-rest/cloudflare.config.ts";

const name = "dodash-paper-autonomous-control";
it("I2: standalone private standby retains only its two SQLite namespaces", () => {
	expect(config({ mode: "early-control-rest" })).toStrictEqual({
		worker: {
			name,
			entrypoint: "early-control-rest.mjs",
			compatibilityDate: "2026-12-22",
			compatibilityFlags: ["nodejs_compat"],
			workersDev: false,
			previewUrls: false,
			triggers: [],
			env: {
				SUPERVISOR: {
					type: "durable-object",
					worker: name,
					exportName: "EarlySupervisor",
				},
				CONTROL: {
					type: "durable-object",
					worker: name,
					exportName: "EarlyControl",
				},
			},
			exports: {
				ControlService: { type: "worker" },
				EarlySupervisor: { type: "durable-object", storage: "sqlite" },
				EarlyControl: { type: "durable-object", storage: "sqlite" },
			},
		},
	});
});
it("I2: no active, implicit or alternate standby profile", () => {
	for (const mode of [
		undefined,
		"",
		"early-control",
		"early",
		"x64-control-rest",
		"dormant",
		"early-control-rest ",
	])
		expect(() => config({ mode })).toThrow("INVALID_PROFILE");
});
