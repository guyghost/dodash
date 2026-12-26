import { afterEach, expect, it, vi } from "vitest";
import { driveClockCloud } from "./clock-cloud-transport.mjs";
import {
	createClockRemotePort,
	destroyClockRemote,
} from "./clock-remote-port.mjs";

const minute = Date.UTC(2026, 11, 26, 12),
	session = "P2.1x-v1";
const runtime = {
	bootId: "12345678-1234-4abc-8123-123456789abc",
	node: "22.23.3",
	platform: "linux",
	arch: "x64",
};
const ack = (seq) => ({
	session,
	bootId: runtime.bootId,
	seq,
	digest: "a".repeat(64),
});
function fixture() {
	let t = minute,
		admitted = true,
		n = 0;
	const fetch = vi.fn(async (_url, { method }) =>
		method === "GET"
			? Response.json(runtime)
			: Response.json({
					kind: ++n === 250 ? "SEAL" : n === 1 ? "PREFIX" : "RELAY",
					seq: n,
				}),
	);
	const container = {
		running: false,
		start: vi.fn(() => {
			container.running = true;
		}),
		getTcpPort: vi.fn(() => ({ fetch })),
		setInactivityTimeout: vi.fn(async () => {}),
		destroy: vi.fn(async () => {
			container.running = false;
		}),
	};
	const port = createClockRemotePort(container, {
		minute,
		scheduledTime: minute,
		now: () => t,
		check: () => admitted,
	});
	const visit = (path, body) =>
		port.fetch(`http://local/${path}`, {
			method: path === "health" ? "GET" : "POST",
			redirect: "error",
			body,
		});
	async function ready() {
		await visit("launch");
		await visit("health");
	}
	return {
		container,
		port,
		visit,
		ready,
		fetch,
		setTime: (value) => {
			t = value;
		},
		veto: () => {
			admitted = false;
		},
	};
}
afterEach(() => vi.useRealTimers());
it("V2: one private launch, at most 30 GETs and exactly 250 distinct POSTs under the P2.1x driver", async () => {
	const { port, container, fetch } = fixture();
	const store = {
		reserve: vi.fn(),
		ready: vi.fn(),
		accept: vi.fn((frame) => ack(frame.seq)),
		seal: vi.fn(),
		fail: vi.fn(),
		stopped: vi.fn(() => ({ code: "MATCH" })),
	};
	expect(await driveClockCloud(store, session, port)).toEqual({
		code: "MATCH",
		seq: 249,
	});
	expect(store.ready).toHaveBeenCalledWith(runtime);
	expect(container.start.mock.calls).toEqual([[{ enableInternet: false }]]);
	expect(container.getTcpPort.mock.calls).toEqual([[8080]]);
	expect(container.setInactivityTimeout.mock.calls).toEqual([[270000]]);
	expect(fetch).toHaveBeenCalledTimes(251);
	for (const [i, [url, init]] of fetch.mock.calls.entries()) {
		expect(url).toBe(
			`http://localhost:8080/${i === 0 ? "health" : i === 1 ? "start" : "next"}`,
		);
		expect(init).toMatchObject({
			method: i === 0 ? "GET" : "POST",
			redirect: "error",
		});
		expect(init.body).toBe(i < 2 ? undefined : JSON.stringify(ack(i - 1)));
	}
	expect(port.stats()).toEqual({
		starts: 1,
		startedAt: minute,
		health: 1,
		posts: 250,
		destroyed: true,
		inFlight: false,
	});
	expect(container.destroy).toHaveBeenCalledOnce();
});
it("V2: health retries stop at attempt 30 without retrying the launch", async () => {
	vi.useFakeTimers();
	const { port, visit, fetch } = fixture();
	fetch.mockRejectedValue(Error("not ready"));
	const result = expect(visit("launch")).rejects.toThrow("UNCERTAIN");
	await vi.advanceTimersByTimeAsync(29000);
	await result;
	expect(port.stats()).toMatchObject({ health: 30, posts: 0, starts: 1 });
	await expect(visit("launch")).rejects.toThrow();
	await port.destroy();
	expect(vi.getTimerCount()).toBe(0);
});
it("V2: expiry between inactivity setup and getTcpPort vetoes health", async () => {
	const { container, visit, setTime, port } = fixture();
	container.setInactivityTimeout.mockImplementation(async () =>
		setTime(minute + 30000),
	);
	await expect(visit("launch")).rejects.toThrow("EXPIRED");
	expect(container.getTcpPort).not.toHaveBeenCalled();
	await port.destroy();
});
it("V2: an unapproved but correctly aligned minute never reaches the runtime", () => {
	const at = Date.UTC(2026, 11, 28);
	const container = { start: vi.fn() };
	expect(() =>
		createClockRemotePort(container, {
			minute: at,
			scheduledTime: at,
			now: () => at,
			check: () => true,
		}),
	).toThrow("INVALID_CONFIG");
	expect(container.start).not.toHaveBeenCalled();
});
it.each([-1, 60000])(
	"V2: refuses launch at offset %i before any side effect",
	async (offset) => {
		const { container, visit, setTime } = fixture();
		setTime(minute + offset);
		await expect(visit("launch")).rejects.toThrow("EXPIRED");
		expect(container.start).not.toHaveBeenCalled();
	},
);
it("V2: recheck after sync prevents the next POST even with a valid ACK", async () => {
	const { port, fetch, setTime, container } = fixture();
	const store = {
		reserve: vi.fn(),
		ready: vi.fn(),
		accept: async () => {
			setTime(minute + 810000);
			return ack(1);
		},
		fail: (code) => ({ code }),
	};
	expect(await driveClockCloud(store, session, port)).toEqual({
		code: "EXPIRED",
		seq: 1,
	});
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(container.destroy).toHaveBeenCalledOnce();
});
it("V2: veto after launch prevents the first POST; destruction remains available", async () => {
	const { visit, ready, veto, fetch, container } = fixture();
	await ready();
	veto();
	await expect(visit("start")).rejects.toThrow("STOP");
	expect(fetch).toHaveBeenCalledOnce();
	expect(await (await visit("destroy")).json()).toEqual({ destroyed: true });
	expect(container.running).toBe(false);
});
it("V2: a refused POST is not retried, even when the caller tries again", async () => {
	const { port, ready, visit, fetch } = fixture();
	await ready();
	fetch.mockRejectedValueOnce(Error("lost"));
	await expect(visit("start")).rejects.toThrow();
	await expect(visit("start")).rejects.toThrow();
	expect(fetch).toHaveBeenCalledTimes(2);
	await port.destroy();
});
it("V2: interruption fences an uncooperative RPC and refuses a concurrent request", async () => {
	const { port, ready, visit, fetch, container } = fixture();
	await ready();
	const result = Promise.withResolvers();
	fetch.mockReturnValueOnce(result.promise);
	const start = visit("start");
	expect(port.stats().inFlight).toBe(true);
	await expect(visit("start")).rejects.toThrow("INVALID_SEQUENCE");
	await Promise.all([
		port.destroy(),
		port.destroy(),
		expect(start).rejects.toThrow("EXPIRED"),
	]);
	result.resolve(Response.json({}));
	expect(container.destroy).toHaveBeenCalledOnce();
	expect(port.stats()).toMatchObject({
		inFlight: false,
		destroyed: true,
		posts: 1,
	});
});
it("V2: M+810 aborts an open body even if the request has already returned headers", async () => {
	vi.useFakeTimers();
	const { ready, visit, fetch, setTime, port } = fixture();
	await ready();
	setTime(minute + 809999);
	const cancel = vi.fn();
	fetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
	const result = expect(visit("start")).rejects.toThrow("EXPIRED");
	await vi.advanceTimersByTimeAsync(1);
	await result;
	expect(cancel).toHaveBeenCalledOnce();
	await port.destroy();
});
it("V2: raw body capped at 2 MiB prior to decoding", async () => {
	const { ready, visit, fetch, port } = fixture();
	await ready();
	fetch.mockResolvedValueOnce(new Response(new Uint8Array(2097153)));
	await expect(visit("start")).rejects.toThrow("INVALID_FRAME");
	await port.destroy();
});
it.each(["oversize", "noncanonical", "foreign"])(
	"V2: refuses %s ACK without a request",
	async (reason) => {
		const { ready, visit, port, fetch } = fixture();
		await ready();
		await visit("start");
		const text =
			reason === "oversize"
				? " ".repeat(4097)
				: reason === "foreign"
					? JSON.stringify(ack(2))
					: ` ${JSON.stringify(ack(1))}`;
		await expect(visit("next", text)).rejects.toThrow("INVALID_FRAME");
		expect(fetch).toHaveBeenCalledTimes(2);
		await port.destroy();
	},
);
it("V2: emergency shutdown requires an observed stop, independently of any session", async () => {
	vi.useFakeTimers();
	const { container } = fixture();
	container.running = true;
	container.destroy.mockResolvedValueOnce(undefined);
	await expect(destroyClockRemote(container)).rejects.toThrow(
		"SHUTDOWN_FAILED",
	);
	container.destroy.mockReturnValueOnce(new Promise(() => {}));
	const stuck = expect(destroyClockRemote(container)).rejects.toThrow(
		"SHUTDOWN_FAILED",
	);
	await vi.advanceTimersByTimeAsync(9000);
	await stuck;
	await destroyClockRemote(container);
	expect(container.running).toBe(false);
	expect(vi.getTimerCount()).toBe(0);
});
