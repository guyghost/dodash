import { afterEach, expect, it, vi } from "vitest";
import config from "./cloudflare.config.ts";
import { autonomousImageReference } from "./stage.mjs";

const name = "dodash-paper-autonomous";
const image = `sha256:${"b".repeat(64)}`;
const repo = `registry.cloudflare.com/${"a".repeat(32)}/${name}`;
const reference = `${repo}@${image}`;
afterEach(() => vi.unstubAllEnvs());
it("V5: stage uses a placeholder unless privately pinned to the same qualified manifest", () => {
	vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
	const placeholder = reference.replace("a".repeat(32), "0".repeat(32));
	expect(autonomousImageReference(image)).toBe(placeholder);
	expect(autonomousImageReference(image, reference)).toBe(reference);
	for (const value of [
		null,
		placeholder,
		`${repo}:latest`,
		reference.replace("cloudflare.com", "example.com"),
		`${repo}-other@${image}`,
		`${repo}@sha256:${"c".repeat(64)}`,
	])
		expect(() => autonomousImageReference(image, value)).toThrow(
			"INVALID_IMAGE",
		);
});
it.each(["dormant", "rollback"])(
	"V5: %s has one pinned named image, durable scheduling and no public or scheduled trigger",
	(mode) => {
		vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
		vi.stubEnv("STOP_PROBE_AT", "1798302060000");
		const { worker, containers } = config({ mode });
		expect(containers).toEqual([
			{
				name,
				schedulingPolicy: "durable-object",
				images: { base: { reference } },
				ssh: { enabled: false },
			},
		]);
		expect(worker).toMatchObject({
			name,
			entrypoint: `${mode}.mjs`,
			workersDev: false,
			previewUrls: false,
			triggers: [],
			exports: {
				AutonomousOwner: { storage: "sqlite", container: containers[0] },
			},
		});
		expect(worker.env).toEqual({
			OWNER: {
				type: "durable-object",
				worker: name,
				exportName: "AutonomousOwner",
			},
			...(mode === "dormant"
				? {
						IMAGE: { type: "json", value: image },
						VERSION: { type: "version-metadata" },
					}
				: {}),
		});
	},
);
it("V3: no activation profile, foreign image or tag", () => {
	vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
	for (const mode of [
		undefined,
		"ARM",
		"active",
		"clock-remote-checkpoint",
		"",
	])
		expect(() => config({ mode })).toThrow("INVALID_PROFILE");
	for (const ref of [
		undefined,
		`${repo}:latest`,
		`${repo}-other@${image}`,
		`${repo}@sha256:${"0".repeat(64)}`,
	]) {
		vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", ref);
		expect(() => config({ mode: "dormant" })).toThrow("INVALID_IMAGE");
	}
});
