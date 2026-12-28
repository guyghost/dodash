import { afterEach, expect, it, vi } from "vitest";
import config from "./early-control/cloudflare.config.ts";

const mode = "early-control",
	name = "dodash-paper-autonomous-control";
const first = Date.UTC(2026, 11, 28, 22),
	last = Date.UTC(2027, 0, 2, 21, 30);
afterEach(() => vi.unstubAllEnvs());
it.each([
	[first, "0 22 28 12 *"],
	[Date.UTC(2027, 0, 1, 1, 2), "2 1 1 1 *"],
	[last, "30 21 2 1 *"],
])(
	"V2: isolated private control, no container or public route, one UTC trigger at %i",
	(at, schedule) => {
		vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", String(at));
		expect(config({ mode })).toEqual({
			worker: {
				name,
				entrypoint: "early-control.mjs",
				compatibilityDate: "2026-12-22",
				compatibilityFlags: ["nodejs_compat"],
				workersDev: false,
				previewUrls: false,
				observability: { enabled: true, headSamplingRate: 1 },
				triggers: [{ type: "scheduled", schedule }],
				env: {
					PROBE_AT: { type: "json", value: at },
					VERSION: { type: "version-metadata" },
					OWNER: {
						type: "worker",
						worker: "dodash-paper-autonomous",
						exportName: "EarlyService",
					},
					MAILBOX: { type: "r2", name: "dodash-paper-early-control" },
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
	},
);
it("V2: no fallback mode, off-window, free-form or imprecise schedule", () => {
	vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", String(first));
	for (const other of [
		undefined,
		"early",
		"dormant",
		"shared",
		"rollback",
		"ARM",
		"qualification",
	])
		expect(() => config({ mode: other })).toThrow("INVALID_PROFILE");
	for (const raw of [
		undefined,
		"",
		String(first - 60000),
		String(last + 60000),
		String(first + 1),
		` ${first}`,
		`${first}.0`,
		`${first}\n`,
	]) {
		vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", raw);
		expect(() => config({ mode })).toThrow("INVALID_PROBE_TIME");
	}
});
