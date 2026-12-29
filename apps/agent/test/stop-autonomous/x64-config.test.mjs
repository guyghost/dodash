import { afterEach, expect, it, vi } from "vitest";
import owner from "./x64/cloudflare.config.ts";
import control from "./x64-control/cloudflare.config.ts";

const name = "dodash-paper-early-x64",
	supervisor = "dodash-paper-early-x64-control";
const image =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
const registry = `registry.cloudflare.com/${"a".repeat(32)}/dodash-paper-autonomous`;
const reference = `${registry}@${image}`;
const first = Date.UTC(2026, 11, 29),
	last = Date.UTC(2027, 0, 2, 20, 30);
const common = {
	compatibilityDate: "2026-12-22",
	compatibilityFlags: ["nodejs_compat"],
	workersDev: false,
	previewUrls: false,
};
const VERSION = { type: "version-metadata" };
const sqlite = { type: "durable-object", storage: "sqlite" };
const service = { type: "worker" };
const container = {
	name,
	schedulingPolicy: "durable-object",
	images: { base: { reference } },
	ssh: { enabled: false },
};
const ownerEnv = {
	OWNER: {
		type: "durable-object",
		worker: name,
		exportName: "AutonomousOwner",
	},
	VERSION,
	IMAGE: { type: "json", value: image },
};
const controlEnv = {
	CONTROL: {
		type: "durable-object",
		worker: supervisor,
		exportName: "EarlyControl",
	},
	VERSION,
};
const AutonomousOwner = { ...sqlite, container };
afterEach(() => vi.unstubAllEnvs());
it.each([
	[first, "0 0 29 12 *"],
	[Date.UTC(2027, 0, 1, 1, 2), "2 1 1 1 *"],
	[last, "30 20 2 1 *"],
])(
	"V6-CF1: exact private pair and unique UTC trigger at %i",
	(at, schedule) => {
		vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
		vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", String(at));
		vi.stubEnv("PAPER_AUTONOMOUS_TRUST", "not-a-pilot");
		const PROBE_AT = { type: "json", value: at };
		expect(owner({ mode: "x64" })).toStrictEqual({
			worker: {
				...common,
				name,
				entrypoint: "x64.mjs",
				observability: { enabled: true, headSamplingRate: 1 },
				triggers: [],
				env: { ...ownerEnv, PROBE_AT },
				exports: { AutonomousOwner, EarlyService: service },
			},
			containers: [container],
		});
		expect(control({ mode: "x64-control" })).toStrictEqual({
			worker: {
				...common,
				name: supervisor,
				entrypoint: "x64-control.mjs",
				triggers: [{ type: "scheduled", schedule }],
				observability: { enabled: true, headSamplingRate: 1 },
				env: {
					...controlEnv,
					PROBE_AT,
					OWNER: { type: "worker", worker: name, exportName: "EarlyService" },
				},
				exports: { EarlyControl: sqlite, ControlService: service },
			},
		});
	},
);
it("V6-CF1: both rests retain the namespaces but no trigger, peer RPC, probe or observability", () => {
	vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
	for (const raw of [undefined, String(first), "invalid"]) {
		vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", raw);
		expect(owner({ mode: "x64-rest" })).toStrictEqual({
			worker: {
				...common,
				name,
				entrypoint: "x64-rest.mjs",
				triggers: [],
				env: ownerEnv,
				exports: { AutonomousOwner },
			},
			containers: [container],
		});
		expect(control({ mode: "x64-control-rest" })).toStrictEqual({
			worker: {
				...common,
				name: supervisor,
				entrypoint: "x64-control-rest.mjs",
				triggers: [],
				env: controlEnv,
				exports: { EarlyControl: sqlite },
			},
		});
	}
});
it("V6-CF1: no fallback to another mode or historical profile", () => {
	vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
	vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", String(first));
	const other = [
		undefined,
		"",
		"early",
		"early-control",
		"dormant",
		"qualification",
		"rollback",
		"ARM",
	];
	for (const mode of [...other, "x64-control", "x64-control-rest"])
		expect(() => owner({ mode })).toThrow("INVALID_PROFILE");
	for (const mode of [...other, "x64", "x64-rest"])
		expect(() => control({ mode })).toThrow("INVALID_PROFILE");
});
it("V6-CF1: active profiles reject off-window times and noncanonical minutes", () => {
	vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
	for (const raw of [
		undefined,
		"",
		String(first - 60000),
		String(last + 60000),
		String(first + 1),
		String(last - 1),
		` ${first}`,
		`${first}.0`,
		`${first}\n`,
	]) {
		vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", raw);
		expect(() => owner({ mode: "x64" })).toThrow("INVALID_PROBE_TIME");
		expect(() => control({ mode: "x64-control" })).toThrow(
			"INVALID_PROBE_TIME",
		);
	}
});
it.each(["x64", "x64-rest"])(
	"V6-CF1: %s pins the historical repository and exact image digest",
	(mode) => {
		vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", String(first));
		for (const ref of [
			undefined,
			"",
			`${registry}:latest`,
			`${registry}@sha256:${"b".repeat(64)}`,
			reference.replace("cloudflare.com", "example.com"),
			reference.replace("dodash-paper-autonomous", name),
			reference.replace("a".repeat(32), "g".repeat(32)),
			`${reference}\n`,
			`${reference}@${image}`,
		]) {
			vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", ref);
			expect(() => owner({ mode })).toThrow("INVALID_IMAGE");
		}
	},
);
