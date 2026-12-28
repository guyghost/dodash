import { execFile, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { arch, availableParallelism, machine, platform } from "node:os";
import { PassThrough } from "node:stream";
import { planAutonomousEarly } from "@dodash/models";
import { beforeEach, expect, it, vi } from "vitest";
import { earlyContainer } from "./early-container.mjs";
import { earlyEndpoint } from "./early-engine-wire.mjs";
import { earlySimulation } from "./early-journal.mjs";
import { earlyLinux } from "./early-linux.mjs";
import { ports } from "./early-workerd-fixture.mjs";

vi.mock("cloudflare:workers", () => ({
	DurableObject: class {},
	WorkerEntrypoint: class {},
}));

// No Docker client, socket or emulator. Inspect the exact argv after the real
// preflight, using independently controlled host, daemon and image evidence.
vi.mock("node:child_process", () => ({ execFile: vi.fn(), spawn: vi.fn() }));
vi.mock("node:os", async (original) => ({
	...(await original()),
	platform: vi.fn(),
	arch: vi.fn(),
	machine: vi.fn(),
	availableParallelism: vi.fn(),
}));
const image =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
const local = "--host=unix:///var/run/docker.sock";
const id = "a".repeat(64);
const info = `linux/x86_64 4 ${12 * 2 ** 30}`;
const inspected = `linux/amd64 ${image}`;
function reply(stdout) {
	execFile.mockImplementationOnce((_bin, _args, _options, callback) =>
		callback(null, { stdout }),
	);
}
beforeEach(() => {
	execFile.mockReset();
	spawn.mockReset();
	platform.mockReturnValue("linux");
	arch.mockReturnValue("x64");
	machine.mockReturnValue("x86_64");
	availableParallelism.mockReturnValue(4);
});

it("V5: both fixed roles start the same private standard-4 and never adopt a running instance", async () => {
	const { event } = earlySimulation();
	const identities = [
		{
			run: event.run,
			manifestHash: event.hash,
			owner: event.owner,
			generation: 1,
		},
		{
			...planAutonomousEarly(Date.UTC(2026, 11, 30), []),
			manifestHash: "b".repeat(64),
			owner: "pilot",
			generation: 1,
		},
	];
	const signal = new AbortController().signal;
	for (const identity of identities) {
		const port = {
			fetch: vi.fn(async () => new Response(null, { status: 403 })),
		};
		const instance = {
			running: false,
			images: { base: image },
			start: vi.fn(() => {
				instance.running = true;
			}),
			destroy: vi.fn(async () => {
				instance.running = false;
			}),
			setInactivityTimeout: vi.fn(),
			getTcpPort: vi.fn(() => port),
		};
		const box = earlyContainer(instance, vi.fn());
		const group = await box.openEngines(identity, signal);
		await expect(box.openEngines(identity, signal)).rejects.toThrow(
			"INVALID_CONFIG",
		);
		expect(instance.start.mock.calls).toEqual([
			[{ image, instance: "standard-4", enableInternet: false }],
		]);
		expect(instance.setInactivityTimeout).toHaveBeenCalledWith(660000);
		expect(instance.getTcpPort).toHaveBeenCalledWith(8080);
		expect(port.fetch).toHaveBeenCalledWith(
			earlyEndpoint,
			expect.objectContaining({
				method: "GET",
				credentials: "omit",
				redirect: "error",
			}),
		);
		await group.producer.close();
		expect(box.stopped()).toBe(false);
		await group.close();
		expect(instance.destroy).toHaveBeenCalledOnce();
		expect(box.stopped()).toBe(true);
	}
});

it("V5: the workerd fixture accepts the same profile and only bridges private lifecycle and readiness", async () => {
	const { event } = earlySimulation();
	const fetch = vi.fn(
		async (url) =>
			new Response(null, { status: url === earlyEndpoint ? 403 : 204 }),
	);
	const { box } = ports({}, { IMAGE: image, COMPUTE: { fetch } }, vi.fn());
	const engines = await box.openEngines(
		{
			run: event.run,
			manifestHash: event.hash,
			owner: event.owner,
			generation: 1,
		},
		new AbortController().signal,
	);
	await engines.close();
	expect(
		fetch.mock.calls.map(([url, options]) => [url, options.method]),
	).toEqual([
		["http://local/start", "POST"],
		[earlyEndpoint, "GET"],
		["http://local/stop", "POST"],
	]);
	expect(box.stopped()).toBe(true);
});

it("V6: no image override, diagnostic profile, ARM, emulation or undersized host", () => {
	for (const overrides of [
		{ emulated: true },
		{ diagnosticArm: true },
		{ cpus: 1 },
	])
		expect(() => earlyLinux(image, overrides)).toThrow("INVALID_PROFILE");
	expect(() => earlyLinux(`sha256:${id}`)).toThrow("INVALID_IMAGE");
	for (const [probe, result] of [
		[platform, "darwin"],
		[arch, "arm64"],
		[machine, "aarch64"],
		[availableParallelism, 3],
	]) {
		probe.mockReturnValueOnce(result);
		expect(() => earlyLinux(image)).toThrow("NATIVE_LINUX_X64_REQUIRED");
	}
	expect(execFile).not.toHaveBeenCalled();
	expect(spawn).not.toHaveBeenCalled();
});

it("V6: refuse daemon or image drift before launch", async () => {
	for (const bad of [
		"linux/aarch64 8 20000000000",
		"linux/x86_64 3 20000000000",
		"linux/amd64 8 10000000000",
		"",
	]) {
		reply(bad);
		await expect(earlyLinux(image).start()).rejects.toThrow("INVALID_DAEMON");
	}
	for (const bad of [`linux/arm64 ${image}`, `linux/amd64 sha256:${id}`]) {
		reply(info);
		reply(bad);
		await expect(earlyLinux(image).start()).rejects.toThrow("INVALID_IMAGE");
	}
	expect(execFile.mock.calls.some(([, args]) => args.includes("run"))).toBe(
		false,
	);
	expect(spawn).not.toHaveBeenCalled();
});

it("V6: exact Linux four-CPU limits, one instance and a single teardown even on racing STOP", async () => {
	const box = earlyLinux(image);
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
	});
	spawn.mockReturnValueOnce(child);
	for (const value of [info, inspected, id, id]) reply(value);
	await box.start();
	await expect(box.start()).rejects.toThrow();
	expect(execFile.mock.calls.map(([bin, args]) => [bin, ...args])).toEqual([
		[
			"docker",
			local,
			"info",
			"--format",
			"{{.OSType}}/{{.Architecture}} {{.NCPU}} {{.MemTotal}}",
		],
		[
			"docker",
			local,
			"image",
			"inspect",
			"--format",
			"{{.Os}}/{{.Architecture}} {{.Id}}",
			image,
		],
		[
			"docker",
			local,
			"run",
			"--pull=never",
			"--platform",
			"linux/amd64",
			"-d",
			"--network=none",
			"--read-only",
			"--cap-drop=ALL",
			"--security-opt=no-new-privileges",
			"--pids-limit=128",
			"--memory=12g",
			"--cpus=4",
			image,
		],
	]);
	expect(spawn.mock.calls[0][1].slice(0, 4)).toEqual([local, "exec", "-i", id]);
	await Promise.all([box.destroy(), box.destroy()]);
	child.stdout.end();
	expect(execFile.mock.calls[3][1]).toEqual([local, "rm", "-f", id]);
	expect(execFile).toHaveBeenCalledTimes(4);
	expect(box.summary()).toEqual({
		starts: 1,
		requests: 0,
		stopped: true,
		image,
		profile: "AMD64_4CPU",
	});
	reply(info);
	reply(inspected);
	const pending = box.start();
	const stopping = box.destroy();
	await expect(pending).rejects.toThrow("STOP");
	await stopping;
	expect(execFile).toHaveBeenCalledTimes(6);
	expect(spawn).toHaveBeenCalledOnce();
	expect(box.summary().stopped).toBe(true);
});
