import { afterEach, expect, it, vi } from "vitest";
import inert from "./cloudflare.config.ts";
import config from "./qualification/cloudflare.config.ts";

const image =
	"sha256:76f0ba6d86be08f5d80e837bb1e1fb140c78bf381470ef2b1e45588830a3bdaa";
const reference = `registry.cloudflare.com/${"a".repeat(32)}/dodash-paper-autonomous@${image}`;
const mode = "qualification";
afterEach(() => vi.unstubAllEnvs());
it("V2: isolated qualification profile adds one UTC schedule and supervision without changing owner or image", () => {
	vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
	for (const at of [Date.UTC(2026, 11, 27), Date.UTC(2026, 11, 30, 23, 59)]) {
		vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", String(at));
		const { worker, containers } = inert({ mode: "dormant" });
		expect(worker.triggers).toEqual([]);
		expect(inert({ mode: "rollback" }).worker.triggers).toEqual([]);
		expect(config({ mode })).toEqual({
			containers,
			worker: {
				...worker,
				entrypoint: "qualification.mjs",
				observability: { enabled: true, headSamplingRate: 1 },
				triggers: [
					{
						type: "scheduled",
						schedule:
							new Date(at).getUTCDate() === 27
								? "0 0 27 12 *"
								: "59 23 30 12 *",
					},
				],
				env: { ...worker.env, PROBE_AT: { type: "json", value: at } },
			},
		});
	}
	expect(() => inert({ mode })).toThrow("INVALID_PROFILE");
	for (const bad of [
		undefined,
		"ARM",
		"active",
		"rollback",
		"dormant",
		"clock-remote",
	])
		expect(() => config({ mode: bad })).toThrow("INVALID_PROFILE");
});
it("V2: refuse any substituted digest, image tag or invalid absolute minute", () => {
	vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
	const start = Date.UTC(2026, 11, 27);
	for (const bad of [
		undefined,
		"",
		String(start + 1),
		String(start - 60000),
		String(Date.UTC(2026, 11, 31)),
		` ${start}`,
	]) {
		vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", bad);
		expect(() => config({ mode })).toThrow("INVALID_PROBE_TIME");
	}
	vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", String(start));
	for (const bad of [
		undefined,
		reference.replace("cloudflare.com", "example.org"),
		reference.replace("autonomous", "agent"),
		`${reference.slice(0, -1)}0`,
		reference.replace(`@${image}`, ":latest"),
	]) {
		vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", bad);
		expect(() => config({ mode })).toThrow("INVALID_IMAGE");
	}
});
