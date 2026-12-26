import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { createClockCloudServer } from "./clock-cloud-server.mjs";
import { frameDigest } from "./clock-cloud-wire.mjs";

const session = "P2.1x-injected-v1";
const ack = ({ session, bootId, seq, digest }) =>
	JSON.stringify({ session, bootId, seq, digest });
// Exercise the real HTTP listener and stream parser without binding a socket.
function endpoint(run) {
	const server = createClockCloudServer({ session, run });
	const [handle] = server.listeners("request");
	return async (
		url,
		body = "",
		headers = {},
		method = "POST",
		res = new EventEmitter(),
	) => {
		const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
			url,
			method,
			headers,
		});
		let status, text;
		res.writeHead = (code) => {
			status = code;
			return res;
		};
		res.end = (data) => {
			text = data;
			res.writableFinished = true;
			res.emit("finish");
		};
		await handle(req, res);
		return { status, text };
	};
}
afterEach(() => vi.useRealTimers());
it("V2: one admission; every next ACK releases exactly one pending record, then a terminal seal", async () => {
	let confirmed = 0;
	const api = endpoint(async (_signal, mirror) => {
		await mirror("PREFIX", {});
		confirmed++;
		for (let i = 0; i < 248; i++) {
			await mirror("RELAY", { index: i });
			confirmed++;
		}
		return { mode: "INJECTED" };
	});
	const health = await api("/health", "", {}, "GET");
	const runtime = JSON.parse(health.text);
	expect(runtime).toEqual({
		node: process.versions.node,
		arch: process.arch,
		platform: process.platform,
		bootId: expect.stringMatching(/^[0-9a-f-]{36}$/),
	});
	expect(await api("/health", "", {}, "GET")).toEqual(health);
	expect((await api("/next")).status).toBe(409);
	const start = api("/start");
	expect((await api("/start")).status).toBe(409);
	let frame = JSON.parse((await start).text);
	expect(frame).toMatchObject({
		kind: "PREFIX",
		seq: 1,
		bootId: runtime.bootId,
		session,
	});
	for (let seq = 1; seq <= 249; seq++) {
		expect(confirmed).toBe(seq - 1);
		expect(frame.digest).toBe(frameDigest(frame));
		const next = JSON.parse((await api("/next", ack(frame))).text);
		expect(next).toMatchObject({
			seq: seq + 1,
			previous: frame.digest,
			kind: seq === 249 ? "SEAL" : "RELAY",
		});
		frame = next;
	}
	expect(confirmed).toBe(249);
	expect(frame.data).toEqual({
		trace: { mode: "INJECTED" },
		acks: Array(249).fill(0),
	});
	expect((await api("/next", ack(frame))).status).toBe(409);
});
it("V2: no HTTP mode override, credential, or input on admission", async () => {
	const run = vi.fn();
	expect(() => createClockCloudServer({ run })).toThrow("REFUSED");
	const api = endpoint(run);
	expect((await api("/start?mode=WALL")).status).toBe(403);
	expect((await api("/start", '{"mode":"WALL"}')).status).toBe(400);
	expect((await api("/start")).status).toBe(409);
	expect(run).not.toHaveBeenCalled();
});
it.each(["digest", "extra", "spaces", "size", "compressed", "order"])(
	"V2: invalid %s ACK aborts without another effect",
	async (fault) => {
		let signal,
			continued = false;
		const api = endpoint(async (s, mirror) => {
			signal = s;
			await mirror("PREFIX", {});
			continued = true;
		});
		const frame = JSON.parse((await api("/start")).text);
		let text = ack(frame);
		if (fault === "digest") text = ack({ ...frame, digest: "f".repeat(64) });
		if (fault === "extra")
			text = JSON.stringify({ ...JSON.parse(text), mode: "WALL" });
		if (fault === "spaces") text += "\n";
		if (fault === "size") text = "x".repeat(4097);
		if (fault === "order")
			text = JSON.stringify({ seq: 1, ...JSON.parse(text) });
		const reply = await api(
			"/next",
			text,
			fault === "compressed" ? { "content-encoding": "gzip" } : {},
		);
		expect(reply).toEqual({ status: 400, text: undefined });
		expect(signal.aborted).toBe(true);
		expect(continued).toBe(false);
		expect((await api("/next", ack(frame))).status).toBe(409);
	},
);
it("V2: interrupted response aborts the owner, duplicate requests never release it", async () => {
	const started = Promise.withResolvers();
	const api = endpoint(async (signal) => {
		started.resolve(signal);
		await new Promise((resolve) =>
			signal.addEventListener("abort", resolve, { once: true }),
		);
	});
	const res = new EventEmitter();
	const pending = api("/start", "", {}, "POST", res);
	const signal = await started.promise;
	expect((await api("/next")).status).toBe(409);
	expect(signal.aborted).toBe(false);
	res.destroyed = true;
	res.emit("close");
	await pending;
	expect(signal.aborted).toBe(true);
});
it("V2: missing ACK is terminal, even if a matching request arrives later", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	let signal;
	const api = endpoint(async (s, mirror) => {
		signal = s;
		await mirror("PREFIX", {});
	});
	const frame = JSON.parse((await api("/start")).text);
	vi.advanceTimersByTime(5000);
	expect(signal.aborted).toBe(true);
	expect((await api("/next", ack(frame))).status).toBe(409);
});
it("V2: an unresponsive producer times out and cannot be restarted", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const started = Promise.withResolvers();
	const api = endpoint(async (signal) => {
		started.resolve(signal);
		await new Promise((resolve) =>
			signal.addEventListener("abort", resolve, { once: true }),
		);
	});
	const result = api("/start");
	const signal = await started.promise;
	vi.advanceTimersByTime(260000);
	expect(signal.aborted).toBe(true);
	expect(await result).toEqual({ status: 500, text: undefined });
	expect((await api("/start")).status).toBe(409);
	expect(vi.getTimerCount()).toBe(0);
});
it.each(["oversize", "throw"])(
	"V2: %s yields an empty error rather than a private diagnostic",
	async (fault) => {
		const api = endpoint(async (_signal, mirror) => {
			if (fault === "throw") throw Error("private");
			await mirror("PREFIX", { private: "x".repeat(2 * 1024 * 1024) });
		});
		expect(await api("/start")).toEqual({ status: 500, text: undefined });
	},
);
