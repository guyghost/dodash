import { afterEach, expect, it, vi } from "vitest";
import config from "./cloudflare.config.ts";

const name = "dodash-paper-stop-container";
const repository = `registry.cloudflare.com/${"a".repeat(32)}/${name}`;
const digest = `sha256:${"b".repeat(64)}`;
const at = (day) => Date.UTC(2026, 11, day, 9, 3);
function build(mode, minute, image = `${repository}@${digest}`) {
	vi.stubEnv(
		"STOP_PROBE_AT",
		minute === undefined ? undefined : String(minute),
	);
	vi.stubEnv("STOP_PROBE_IMAGE", image);
	return config({ mode });
}
afterEach(() => vi.unstubAllEnvs());

it("pins one private instance, one UTC tick and both release identities", () => {
	for (const day of [26, 27]) {
		const { worker, containers } = build("clock-remote", at(day));
		expect(containers).toEqual([
			{
				name,
				image: { reference: `${repository}@${digest}` },
				instanceType: "standard-2",
				maxInstances: 1,
				ssh: { enabled: false },
			},
		]);
		expect(worker).toMatchObject({
			name,
			entrypoint: "clock-remote-worker.mjs",
			workersDev: false,
			previewUrls: false,
		});
		expect(worker.exports.ContainerProbe).toEqual({
			type: "durable-object",
			storage: "sqlite",
			container: containers[0],
		});
		expect(worker.triggers).toEqual([
			{ type: "scheduled", schedule: `3 9 ${day} 12 *` },
		]);
		expect(worker.env).toEqual({
			PROBE: {
				type: "durable-object",
				worker: name,
				exportName: "ContainerProbe",
			},
			PROBE_AT: { type: "json", value: String(at(day)) },
			PROBE_IMAGE: { type: "json", value: digest },
			VERSION: { type: "version-metadata" },
		});
	}
});
it("rejects mutable or foreign images and off-calendar or unaligned minutes", () => {
	for (const stamp of [undefined, at(26) + 1, at(25), at(28), "foo"])
		expect(() => build("clock-remote", stamp)).toThrow("INVALID_PROBE_TIME");
	for (const image of [
		`${repository}:p21j-abcdefa`,
		`${repository}@sha256:${"0".repeat(64)}`,
		`${repository}-other@${digest}`,
	])
		expect(() => build("clock-remote", at(26), image)).toThrow();
});
it("restores a triggerless private Worker even if the previous minute remains in the environment", () => {
	const { worker } = build("restore-dormant", at(26));
	expect(worker).toMatchObject({
		name,
		entrypoint: "restore-worker.ts",
		workersDev: false,
		previewUrls: false,
		triggers: [],
	});
	expect(Object.keys(worker.env)).toEqual(["PROBE"]);
});
it("keeps earlier modes separate from remote bindings and calendar", () => {
	for (const [mode, day, file] of [
		["restore", 23, "restore-worker.ts"],
		["restore-wake", 24, "restore-worker.ts"],
		["interlock", 25, "restore-worker.ts"],
		["reconcile", 26, "reconcile-worker.ts"],
		["parity", 23, "worker.ts"],
	]) {
		const { worker } = build(mode, at(day));
		expect(worker.entrypoint).toBe(file);
		expect(worker.env.PROBE_IMAGE).toBeUndefined();
		expect(worker.env.VERSION).toBeUndefined();
		expect(() => build(mode, at(27))).toThrow("INVALID_PROBE_TIME");
	}
});
