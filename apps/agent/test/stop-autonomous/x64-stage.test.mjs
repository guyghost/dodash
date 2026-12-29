import { afterEach, expect, it, vi } from "vitest";
import owner from "./x64/cloudflare.config.ts";
import { validateX64Code, x64Bundle } from "./x64-bundle.mjs";
import control from "./x64-control/cloudflare.config.ts";
import { buildX64Stage, verifyX64Profile } from "./x64-stage.mjs";
import { x64Refusal, x64Witness } from "./x64-witness.mjs";

const at = Date.UTC(2026, 11, 29, 1, 25);
const digest =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
const reference = `registry.cloudflare.com/${"a".repeat(32)}/dodash-paper-autonomous@${digest}`;
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});
it("V6-CF1: invalid image, minute and operational profiles fail before staging", async () => {
	for (const t of [at - 1, String(at), Date.UTC(2027, 0, 2, 20, 31)])
		await expect(buildX64Stage(null, t, reference)).rejects.toThrow(
			"INVALID_PROBE_TIME",
		);
	for (const pin of [
		reference.replace(digest, "latest"),
		reference.replace("autonomous", "early-x64"),
	])
		await expect(buildX64Stage(null, at, pin)).rejects.toThrow("INVALID_IMAGE");
	for (const mode of ["early", "early-control", "rollback"])
		await expect(x64Bundle(mode)).rejects.toThrow("INVALID_PROFILE");
});
it.each(["x64", "x64-control"])(
	"V6-G1 / V6-D1: %s binds exactly one fresh identity and rejects other roles, v1, d and missing guards",
	async (mode) => {
		const code = await x64Bundle(mode);
		const role = mode === "x64" ? "qualification" : "control";
		const name = `P2.1z10g-x64-${role}`;
		const other = mode === "x64" ? "control" : "qualification";
		expect(code.split(name)).toHaveLength(2);
		for (const altered of [
			code.replace(name, `P2.1z10-v1-${role}`),
			code.replace(name, `P2.1z10d-x64-${role}`),
			code.replace(name, ""),
			code.replaceAll("validClosure(", "removed("),
			code.replaceAll("validOpening(", "removed("),
			code.replace(name, `P2.1z10g-x64-${other}`),
			code.replace(name, `${name}-copy`),
			code.replace("INVALID_IDENTITY", "removed"),
			...[
				"PREPARE",
				"CHALLENGE",
				"CONFIRM",
				"ACK",
				"STOP_READY",
				"STOPPED",
				"closing",
			].map((type) => code.replaceAll(`"${type}"`, '"removed"')),
			`${code}\n// P2.1z10-v1-${role}`,
			`${code}\n// ${name}`,
		])
			expect(() => validateX64Code(mode, altered)).toThrow();
	},
);
it.each(["x64", "x64-control", "x64-rest", "x64-control-rest"])(
	"V6-CF1: %s rejects substitutions in emitted code, bindings, image and triggers",
	async (mode) => {
		vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", reference);
		vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", String(at));
		const {
			worker: { entrypoint, ...worker },
			containers,
		} = (mode.includes("control") ? control : owner)({ mode });
		const container = containers?.[0] ?? null;
		if (container) worker.exports.AutonomousOwner.container = container.name;
		const mainModule = entrypoint.replace(".mjs", ".js");
		const modules = { [mainModule]: { type: "esm" } };
		if (worker.observability)
			modules[`${mainModule}.map`] = { type: "sourcemap" };
		worker.manifest = { type: "complete", mainModule, modules };
		const code = await x64Bundle(mode);
		const verify = (changes = {}) =>
			verifyX64Profile(mode, at, reference, {
				worker,
				container,
				code,
				mainModule,
				...changes,
			});
		verify();
		for (const term of ["blockConcurrencyWhile", "X64_REFUSAL"]) {
			const altered = mode.endsWith("-rest")
				? `${code}\n// ${term}`
				: code.replaceAll(term, "removed");
			expect(() => verify({ code: altered })).toThrow();
		}
		for (const extra of [
			"globalThis.fetch('x')",
			"const f = fetch;",
			"// P2.1z10d-x64-control",
			"// P2.1z10g-x64-qualification",
			"// P2.1z10x-x64-other",
			"// P2.1z10-v1-control",
			"function seedClosed(){}",
			"pilot.arm(bytes)",
			"scheduled(){}",
			"container.start({enableInternet:true})",
		])
			expect(() => verify({ code: `${code}\n${extra}` })).toThrow();
		for (const change of [
			{ name: "dodash-paper-autonomous" },
			{ triggers: [{ type: "scheduled", schedule: "* * * * *" }] },
			{ env: { ...worker.env, TRUST: { type: "json", value: {} } } },
			{ env: { ...worker.env, PROBE_AT: { type: "json", value: at + 60000 } } },
		])
			expect(() => verify({ worker: { ...worker, ...change } })).toThrow();
		expect(() =>
			verify({
				container: container
					? { ...container, images: { base: { reference: "other" } } }
					: {},
			}),
		).toThrow();
		if (mode === "x64")
			expect(() =>
				verify({ code: code.replace("standard-4", "standard-2") }),
			).toThrow();
	},
);
it("V6-R2: the bench records only the first closed refusal, never arbitrary values or exceptions", () => {
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	for (const reason of [
		"ALARM_COMMIT",
		"PULSE_FORMAT",
		"PULSE_IDENTITY",
		"PULSE_CHALLENGE",
		"PULSE_CLOCK",
		"PULSE_EXPIRED",
		"PULSE_CONFIRM",
		"WATCH_LOST",
		"STEP",
		"STOP",
		"sensitive",
		new Error("private"),
	]) {
		const refuse = x64Refusal();
		refuse(reason);
		refuse("STOP");
	}
	expect(log.mock.calls).toEqual(
		[
			"ALARM_COMMIT",
			"PULSE_FORMAT",
			"PULSE_IDENTITY",
			"PULSE_CHALLENGE",
			"PULSE_CLOCK",
			"PULSE_EXPIRED",
			"PULSE_CONFIRM",
			"WATCH_LOST",
			"STEP",
			"STOP",
			"UNCERTAIN",
			"UNCERTAIN",
		].map((code) => [JSON.stringify({ event: "X64_REFUSAL", code })]),
	);
	log.mockImplementation(() => {
		throw Error("unavailable");
	});
	expect(() => x64Refusal()("STEP")).not.toThrow();
});

it("V6-CF1: port witness counts actual starts, POST attempts and replies without recording frames", async () => {
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	const target = {
		running: false,
		start() {
			this.running = true;
		},
		destroy() {
			this.running = false;
		},
		getTcpPort() {
			return {
				fetch: vi
					.fn()
					.mockResolvedValueOnce({ status: 403 })
					.mockResolvedValueOnce({ status: 200 })
					.mockRejectedValueOnce(Error("lost")),
			};
		},
	};
	const box = x64Witness(target);
	box.start({});
	const port = box.getTcpPort(8080);
	await port.fetch("private", { method: "GET" });
	await port.fetch("private", { method: "POST", body: "hidden" });
	await expect(port.fetch("private", { method: "POST" })).rejects.toThrow(
		"lost",
	);
	await box.destroy();
	box.start({});
	await box.destroy();
	expect(log.mock.calls.map(([line]) => JSON.parse(line))).toEqual(
		[1, 2].map((starts) => ({
			event: "X64_PORT",
			starts,
			requests: 2,
			replies: 1,
			stopped: true,
		})),
	);
});
