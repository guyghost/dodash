import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autonomousQualificationImage as image } from "@dodash/models";
import { afterEach, expect, it, vi } from "vitest";
import inert from "./cloudflare.config.ts";
import * as linux from "./linux.mjs";
import qualification from "./qualification/cloudflare.config.ts";
import shared from "./shared/cloudflare.config.ts";
import { buildSharedStage, sharedBundle } from "./shared-stage.mjs";
import { compileAutonomousProfile } from "./stage.mjs";

// Stop at the CLI boundary. No cf process, credentials or account in tests.
vi.mock("./stage.mjs", async (importOriginal) => ({
	...(await importOriginal()),
	compileAutonomousProfile: vi.fn(async () => {
		throw Error("OFFLINE_BOUNDARY");
	}),
}));

const reference = `registry.cloudflare.com/${"0".repeat(32)}/dodash-paper-autonomous@${image}`;
const mode = "shared";
const first = Date.UTC(2026, 11, 28, 0, 10);
const historicalContext =
	"79f029b16be3e2f5c8663301e1dd9bf907b3c3b6457659939c4ecd8c0a0d6a95";
it("V3: legacy staging refuses the changed native context before invoking cf", async () => {
	const dir = await mkdtemp(join(tmpdir(), "paper-shared-drift-"));
	try {
		const stage = join(dir, "stage");
		await expect(buildSharedStage(stage, first)).rejects.toMatchObject({
			code: "ERR_ASSERTION",
			expected: historicalContext,
		});
		expect(compileAutonomousProfile).not.toHaveBeenCalled();
		expect(
			await linux.autonomousImageContextHash(join(stage, "context")),
		).not.toBe(historicalContext);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 30000);
it("V3: given the historical native pin, offline staging reproducibly bundles only the probe before cf", async () => {
	const dir = await mkdtemp(join(tmpdir(), "paper-shared-"));
	const stage = join(dir, "stage");
	try {
		expect(vi.isMockFunction(compileAutonomousProfile)).toBe(true);
		await expect(buildSharedStage(stage, first + 60000)).rejects.toThrow(
			"INVALID_PROBE_TIME",
		);
		await expect(buildSharedStage(stage, first, reference)).rejects.toThrow(
			"INVALID_IMAGE",
		);
		vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", "ignored");
		vi.spyOn(linux, "autonomousImageContextHash").mockResolvedValueOnce(
			historicalContext,
		);
		await expect(buildSharedStage(stage, first)).rejects.toThrow(
			"OFFLINE_BOUNDARY",
		);
		const cwd = join(stage, "a");
		expect(compileAutonomousProfile).toHaveBeenCalledExactlyOnceWith(
			cwd,
			mode,
			reference,
			first,
		);
		const bundle = await readFile(join(cwd, "shared.mjs"), "utf8");
		expect(bundle).toBe(await sharedBundle());
		expect(bundle).toContain("SHARED-P2.1z7-v2");
		expect(bundle).toContain("https://api.hyperliquid.xyz/info");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 30000);
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.clearAllMocks();
});
it.each([
	[first, "9 0 28 12 *"],
	[Date.UTC(2026, 11, 28, 18), "59 17 28 12 *"],
	[Date.UTC(2026, 11, 29, 12, 35), "34 12 29 12 *"],
	[Date.UTC(2026, 11, 30, 23, 55), "54 23 30 12 *"],
])(
	"V3 shared only: preserved namespace and native image, one dated close %i",
	(at, schedule) => {
		vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
		vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", String(at));
		const { worker, containers } = inert({ mode: "dormant" });
		expect(shared({ mode })).toEqual({
			containers,
			worker: {
				...worker,
				entrypoint: "shared.mjs",
				observability: { enabled: true, headSamplingRate: 1 },
				triggers: [{ type: "scheduled", schedule }],
				env: { ...worker.env, PROBE_AT: { type: "json", value: at } },
			},
		});
		expect(worker.triggers).toEqual([]);
		expect(inert({ mode: "rollback" }).worker.triggers).toEqual([]);
		expect(() => inert({ mode })).toThrow("INVALID_PROFILE");
		expect(() => qualification({ mode })).toThrow("INVALID_PROFILE");
		for (const bad of [
			undefined,
			"qualification",
			"dormant",
			"rollback",
			"active",
			"ARM",
			"SIMULATE",
		])
			expect(() => shared({ mode: bad })).toThrow("INVALID_PROFILE");
	},
);
it("V3 rejects noncanonical timestamps, dispatch times, other dates and revisions 0/1 on each UTC day", () => {
	vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
	for (const bad of [
		undefined,
		"",
		` ${first}`,
		`0${first}`,
		`${first}.0`,
		String(first + 1),
		String(first + 60000),
		String(Date.UTC(2026, 11, 27, 23, 55)),
		String(Date.UTC(2026, 11, 31, 0, 10)),
		...[28, 29, 30].flatMap((d) =>
			[0, 5].map((m) => String(Date.UTC(2026, 11, d, 0, m))),
		),
	]) {
		vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", bad);
		expect(() => shared({ mode })).toThrow("INVALID_PROBE_TIME");
	}
});
it("V3 rejects a missing, foreign, tagged or substituted image", () => {
	vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", String(first));
	for (const bad of [
		undefined,
		reference.replace("cloudflare.com", "example.org"),
		reference.replace("autonomous", "agent"),
		reference.replace(`@${image}`, ":latest"),
		`${reference.slice(0, -1)}0`,
		reference.replace("0".repeat(32), "abc"),
	]) {
		vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", bad);
		expect(() => shared({ mode })).toThrow("INVALID_IMAGE");
	}
});
