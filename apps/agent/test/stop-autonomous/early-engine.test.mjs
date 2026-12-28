import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { planAutonomousEarly, STOP_DAY } from "@dodash/models";
import { expect, it, vi } from "vitest";
import { autonomousCandles } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { autonomousBatch } from "../../scripts/paper-stop-autonomous-market.mjs";
import {
	digest,
	emptyBook,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import {
	createEarlyEngines,
	earlyEnginePort,
	isEarlyProducer,
	isEarlyReaders,
} from "./early-engine.mjs";
import {
	earlyEndpoint,
	earlyHead,
	earlyIdentity,
} from "./early-engine-wire.mjs";
import { earlySimulation } from "./early-journal.mjs";
import { createEarlyImage } from "./image.mjs";
import { autonomousImageContextHash } from "./linux.mjs";
import { identity, reply } from "./wire.mjs";

const plan = planAutonomousEarly(Date.UTC(2026, 11, 28, 22), []);
const binding = {
	...plan,
	manifestHash: digest("offline-test"),
	generation: 1,
	owner: "owner",
};
const { event } = earlySimulation();
const synthetic = {
	run: event.run,
	manifestHash: event.hash,
	generation: 1,
	owner: event.owner,
};
const first = autonomousBatch(
	plan.startAt,
	1,
	autonomousCandles(plan.startAt, 1),
);
function open(request = vi.fn(), destroy = vi.fn()) {
	return createEarlyEngines({ ...binding, request, destroy });
}

it("V2: exactly the five EARLY grids, UTC year roll, closed historical domain, pinned qualification and cold epoch", () => {
	for (let d = 0; d < 5; d++) {
		const qualifiedAt = Date.UTC(2026, 11, 29 + d, 22);
		const grid = planAutonomousEarly(qualifiedAt, []);
		const pin = earlyIdentity({ ...binding, ...grid });
		expect(pin.startAt).toBe(Date.UTC(2026, 11, 30 + d));
		expect(() =>
			earlyIdentity({ ...binding, ...grid, qualifiedAt: qualifiedAt + 1 }),
		).toThrow("INVALID_CONFIG");
		expect(() => identity({ ...binding, ...grid })).toThrow("INVALID_CONFIG");
	}
	for (const patch of [
		{ run: "PAPER-C-20270131-v1" },
		{ run: "SIM-private" },
		{ run: synthetic.run },
		{ manifestHash: synthetic.manifestHash },
		{ qualifiedAt: undefined },
		{ generation: 0 },
		{ owner: "" },
		{ startAt: STOP_DAY.startAt },
		{ profile: "ROUNDED" },
	])
		expect(() => earlyIdentity({ ...binding, ...patch })).toThrow(
			"INVALID_CONFIG",
		);
	for (const patch of [
		{ manifestHash: binding.manifestHash },
		{ owner: "new" },
		{ generation: 2 },
		{ qualifiedAt: plan.qualifiedAt + 1 },
	])
		expect(() => earlyIdentity({ ...synthetic, ...patch })).toThrow(
			"INVALID_CONFIG",
		);
	const recovered = earlyIdentity({
		...synthetic,
		generation: 2,
		owner: "fresh",
	});
	const frame = earlyHead(recovered, "first").reserve("CANDIDATE", first);
	expect(frame).toMatchObject({
		epoch: 2,
		generation: 2,
		seq: 1,
		revision: 1,
		parentHash: emptyBook,
		owner: "fresh",
	});
	for (const profile of [binding, synthetic]) {
		const head = earlyHead(earlyIdentity(profile), "producer");
		expect(() =>
			head.reserve("CANDIDATE", { ...first, close: first.close + 1 }),
		).toThrow("INVALID_TIME");
		expect(() =>
			head.reserve("CANDIDATE", { ...first, fingerprint: "changed" }),
		).toThrow("INVALID_SOURCE");
	}
});

it("V2: no fallback, unforgeable ordered lanes, last release destroys once, no green closure on lost teardown", async () => {
	const destroy = vi.fn(async () => {
		throw Error("internal");
	});
	const a = open(undefined, destroy),
		b = open();
	const { producer, first, second } = a;
	expect(isEarlyProducer(producer)).toBe(true);
	expect(isEarlyProducer(first)).toBe(false);
	expect(isEarlyProducer({ ...producer })).toBe(false);
	expect(isEarlyReaders(first, second)).toBe(true);
	for (const pair of [
		[first, first],
		[second, first],
		[first, b.second],
		[producer, second],
		[{ ...first }, second],
	])
		expect(isEarlyReaders(...pair)).toBe(false);
	await Promise.all([
		producer.close(),
		producer.close(),
		first.close(),
		b.close(),
	]);
	expect(isEarlyProducer(producer)).toBe(false);
	expect(isEarlyReaders(first, second)).toBe(false);
	expect(destroy).not.toHaveBeenCalled();
	await expect(second.close()).rejects.toThrow("UNCERTAIN");
	await expect(a.close()).rejects.toThrow("UNCERTAIN");
	expect(destroy).toHaveBeenCalledOnce();
	const fetch = vi.fn();
	expect(() => earlyEnginePort({ running: false })).toThrow("INVALID_CONFIG");
	const port = earlyEnginePort({
		running: true,
		getTcpPort: () => ({ fetch }),
	});
	const init = { method: "POST", credentials: "omit", redirect: "error" };
	expect(() => port.request("http://engine/v1", init)).toThrow();
	expect(() =>
		port.request(earlyEndpoint, { ...init, redirect: "follow" }),
	).toThrow();
	expect(fetch).not.toHaveBeenCalled();
});

it("V2/V3: a lane-swapped reply aborts an in-flight sibling and cannot be retried", async () => {
	const destroy = vi.fn();
	let signal;
	const request = vi.fn((_url, init) => {
		const { digest: _, ...frame } = JSON.parse(init.body);
		if (frame.lane === "producer") {
			signal = init.signal;
			return new Promise(() => {});
		}
		frame.lane = "second";
		return Response.json(
			reply({ ...frame, digest: digest(frame) }, null, "CONFLICT"),
		);
	});
	const group = open(request, destroy);
	await Promise.all([
		expect(group.producer.candidate(first)).rejects.toThrow("STOP"),
		expect(group.first.candidate(first)).rejects.toThrow("MISMATCH"),
	]);
	await expect(group.second.candidate(first)).rejects.toThrow("STOP");
	await group.close();
	expect(signal.aborted).toBe(true);
	expect(destroy).toHaveBeenCalledOnce();
	expect(request).toHaveBeenCalledTimes(2);
});

it("V2/V3: reproducible private EARLY bundle, native C, three independent processes on one socket and loss between calls", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "early-engine-"));
	const a = join(cwd, "a"),
		b = join(cwd, "b");
	const exec = promisify(execFile);
	try {
		await Promise.all([
			createEarlyImage(a),
			exec(
				process.execPath,
				[join(import.meta.dirname, "image.mjs"), "--early", b],
				{ cwd, env: {} },
			),
		]);
		expect(await autonomousImageContextHash(a)).toEqual(
			await autonomousImageContextHash(b),
		);
		const server = join(a, "server.mjs");
		const source = await readFile(server, "utf8");
		expect(source).toContain(earlyEndpoint);
		expect(source).not.toMatch(
			/api\.hyperliquid|oracle\.json|autonomousCandles|\.fixture\.|registerHooks/,
		);
		const { stdout } = await exec(
			process.execPath,
			[
				"--no-experimental-fetch",
				join(import.meta.dirname, "early-engine-probe.mjs"),
				server,
			],
			{ cwd, env: {}, timeout: 90000, maxBuffer: 16384 },
		);
		expect(stdout.trim()).toBe("OFFLINE NOT_AUTHORIZED PASS");
	} finally {
		await rm(cwd, { force: true, recursive: true });
	}
}, 110000);
