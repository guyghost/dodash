import { STOP_DAY } from "@dodash/models";
import { expect, it, vi } from "vitest";
import { emptyBook } from "../../scripts/paper-stop-autonomous-proof.mjs";
import {
	createEngineClient,
	enginePort,
	engineStartOptions,
} from "./engine.mjs";
import { endpoint, limit, reply } from "./wire.mjs";

const binding = {
	run: "SIM-private",
	owner: "owner",
	generation: 1,
	manifestHash: "1".repeat(64),
};
const grid = { close: STOP_DAY.firstClose };
function client(request, destroy = vi.fn()) {
	return createEngineClient({ ...binding, request, destroy });
}

it("V3: only the fixed private port; no start, Internet, credentials, redirect or ambient transport", async () => {
	const container = {
		running: false,
		start: vi.fn(),
		getTcpPort: vi.fn(),
		destroy: vi.fn(),
	};
	expect(engineStartOptions()).toEqual({ enableInternet: false });
	expect(Object.isFrozen(engineStartOptions())).toBe(true);
	expect(() => enginePort(container)).toThrow("INVALID_CONFIG");
	expect(() => createEngineClient({ ...binding, destroy: vi.fn() })).toThrow(
		"INVALID_CONFIG",
	);
	container.running = true;
	container.destroy.mockImplementation(() => {
		container.running = false;
	});
	const fetch = vi.fn(async () => {
		throw Error("CONFLICT");
	});
	container.getTcpPort.mockReturnValue({ fetch });
	const port = enginePort(container);
	expect(container.getTcpPort).toHaveBeenCalledWith(8080);
	expect(() => port.request("http://other/v1", {})).toThrow();
	const engine = createEngineClient({ ...binding, ...port });
	await expect(engine.candidate(grid)).rejects.toThrow("UNCERTAIN");
	await expect(engine.candidate(grid)).rejects.toThrow("STOP");
	await engine.close();
	expect(fetch).toHaveBeenCalledOnce();
	expect(fetch).toHaveBeenCalledWith(
		endpoint,
		expect.objectContaining({
			method: "POST",
			credentials: "omit",
			redirect: "error",
			headers: { "content-type": "application/json" },
		}),
	);
	expect(container.start).not.toHaveBeenCalled();
	expect(container.destroy).toHaveBeenCalledOnce();
});

it("V3: validate the entire durable head and reject foreign run/profile, stale owner, generation and parent", async () => {
	const config = { ...binding, request: vi.fn(), destroy: vi.fn() };
	for (const patch of [
		{ owner: "" },
		{ generation: 0 },
		{ profile: "ROUNDED" },
		{ manifestHash: emptyBook },
		{ run: "PAPER-C-20270131-v2" },
	])
		expect(() => createEngineClient({ ...config, ...patch })).toThrow(
			"INVALID_CONFIG",
		);
	const engine = createEngineClient(config);
	const state = {
		...binding,
		hash: binding.manifestHash,
		bookHash: emptyBook,
		revision: 0,
	};
	expect(engine.matches(state)).toBe(true);
	for (const key of [
		"owner",
		"generation",
		"run",
		"hash",
		"bookHash",
		"revision",
	])
		expect(engine.matches({ ...state, [key]: null })).toBe(false);
	await engine.close();
	expect(engine.matches(state)).toBe(false);
	const day = createEngineClient({ ...config, run: "PAPER-C-20270131-v1" });
	await expect(day.candidate({ close: grid.close + 300000 })).rejects.toThrow(
		"INVALID_TIME",
	);
	expect(config.request).not.toHaveBeenCalled();
});

it("V3: STOP interrupts an unresponsive port, destroys once, discards late results and never resends", async () => {
	const pending = Promise.withResolvers();
	const request = vi.fn(() => pending.promise),
		destroy = vi.fn();
	const engine = client(request, destroy);
	const job = engine.candidate(grid);
	const { signal, body } = request.mock.calls[0][1];
	await Promise.all([
		engine.close(),
		engine.close(),
		expect(job).rejects.toThrow("STOP"),
	]);
	expect(signal.aborted).toBe(true);
	pending.resolve(Response.json(reply(JSON.parse(body), null, "CONFLICT")));
	await expect(engine.publish({})).rejects.toThrow("STOP");
	expect(engine.parent()).toBeNull();
	expect(request).toHaveBeenCalledOnce();
	expect(destroy).toHaveBeenCalledOnce();
});

it("V3: bound candidate and destruction despite a non-cancellable port", async () => {
	vi.useFakeTimers();
	try {
		const blocked = () => new Promise(() => {});
		const engine = client(blocked, blocked);
		const job = expect(engine.candidate(grid)).rejects.toThrow("EXPIRED");
		await vi.advanceTimersByTimeAsync(50000);
		await job;
		const closed = expect(engine.close()).rejects.toThrow("UNCERTAIN");
		await vi.advanceTimersByTimeAsync(9000);
		await closed;
	} finally {
		vi.useRealTimers();
	}
});

it("V3: enforce byte limits and reject rehashed foreign replies, corrupt payloads, and free text", async () => {
	const request = vi.fn();
	await expect(
		client(request).candidate({ ...grid, data: "x".repeat(limit) }),
	).rejects.toThrow("INVALID_SOURCE");
	expect(request).not.toHaveBeenCalled();
	for (const respond of [
		() =>
			new Response(new Uint8Array(limit + 1), {
				headers: { "content-type": "application/json" },
			}),
		(frame) => Response.json(reply({ ...frame, seq: 2 }, null, "CONFLICT")),
		(frame) =>
			Response.json(reply({ ...frame, digest: emptyBook }, null, "CONFLICT")),
		(frame) =>
			Response.json({ ...reply(frame, null, "CONFLICT"), code: "STOP" }),
		(frame) => Response.json(reply(frame, null, "a message")),
	]) {
		const engine = client((_url, init) => respond(JSON.parse(init.body)));
		await expect(engine.candidate(grid)).rejects.toThrow("MISMATCH");
		await expect(engine.candidate(grid)).rejects.toThrow("STOP");
	}
});
