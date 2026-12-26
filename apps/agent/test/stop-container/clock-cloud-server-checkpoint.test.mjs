import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runCheckpointMarketClock as run } from "../../scripts/paper-stop-market-clock-runner.mjs";
import { createClockCheckpointServer } from "./clock-cloud-server-checkpoint.mjs";
import { createClockCloudChannel, frameDigest } from "./clock-cloud-wire.mjs";

// No sockets, clock trial or host override in the image. Substitute the host
// guard and the native process solely at the test module boundary.
vi.mock("../../scripts/paper-stop-market-clock-runner.mjs", () => ({
	runCheckpointMarketClock: vi.fn(),
}));
vi.mock("./clock-cloud-server-http.mjs", async (original) => ({
	...(await original()),
	requireWallHost: vi.fn(),
}));
const at = Date.UTC(2026, 11, 27, 23, 59);
const ack = ({ session, bootId, seq, digest }) => ({
	session,
	bootId,
	seq,
	digest,
});
const trace = { mode: "WALL", traceHash: "a".repeat(64) };
const checkpoint = { verifiedDigest: "c".repeat(64) };
function runner(receipts = [], fault = "") {
	run.mockImplementation(async (dir, signal, mirror) => {
		mkdirSync(dir);
		writeFileSync(join(dir, "clock-trace.json"), JSON.stringify(trace));
		for (let seq = 1; seq <= 249; seq++) {
			signal.throwIfAborted();
			receipts.push(await mirror(seq === 1 ? "PREFIX" : "RELAY", { seq }));
		}
		return {
			proof: { ...trace, state: { code: fault === "state" ? "FAIL" : "PASS" } },
			checkpoint:
				fault === "missing"
					? null
					: fault === "oversize"
						? { data: "x".repeat(2097152) }
						: checkpoint,
		};
	});
}
async function endpoint() {
	const [handle] = createClockCheckpointServer().listeners("request");
	async function request(url, body = "", headers = {}) {
		const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
			method: url === "/health" ? "GET" : "POST",
			url,
			headers,
		});
		const res = new EventEmitter();
		let status, data;
		res.writeHead = (code) => {
			status = code;
			return res;
		};
		res.end = (text) => {
			if (text) data = JSON.parse(text);
			res.writableFinished = true;
			res.emit("finish");
		};
		await handle(req, res);
		return { status, data };
	}
	const {
		data: { bootId },
	} = await request("/health");
	const identity = {
		object: "P2.1y2-v1",
		at,
		version: randomUUID(),
		image: `sha256:${"b".repeat(64)}`,
		bootId,
	};
	return { request, identity };
}
beforeEach(() => {
	run.mockReset();
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	vi.setSystemTime(at + 61000);
});
afterEach(() => vi.useRealTimers());
it.each([
	"missing",
	"earlier",
	"later",
	"fraction",
	"wrong-profile",
	"boot",
	"image",
	"version",
	"string",
	"extra",
	"spaces",
	"order",
	"oversize",
	"compressed",
	"future",
	"expired",
])(
	"V4: rejects %s start, never rearming or permitting a profile switch",
	async (fault) => {
		const { request, identity } = await endpoint();
		expect((await request("/start?mode=INJECTED")).status).toBe(403);
		switch (fault) {
			case "earlier":
				identity.at = Date.UTC(2026, 11, 25, 23, 59);
				vi.setSystemTime(identity.at);
				break;
			case "later":
				identity.at = Date.UTC(2026, 11, 28);
				vi.setSystemTime(identity.at);
				break;
			case "fraction":
				identity.at++;
				break;
			case "wrong-profile":
				identity.object = "P2.1y-v1";
				break;
			case "boot":
				identity.bootId = randomUUID();
				break;
			case "image":
				identity.image = `sha256:${"0".repeat(64)}`;
				break;
			case "version":
				identity.version = "invalid";
				break;
			case "string":
				identity.at = String(at);
				break;
			case "extra":
				identity.mode = "WALL";
				break;
			case "expired":
				vi.setSystemTime(at + 810000);
				break;
			case "future":
				vi.setSystemTime(at - 1);
				break;
		}
		let body = JSON.stringify(identity);
		if (fault === "missing") body = "";
		if (fault === "order")
			body = JSON.stringify({ bootId: identity.bootId, ...identity });
		if (fault === "oversize") body = " ".repeat(4097);
		if (fault === "spaces") body += "\n";
		const result = await request(
			"/start",
			body,
			fault === "compressed" ? { "content-encoding": "gzip" } : {},
		);
		expect(result).toEqual({ status: 400, data: undefined });
		expect((await request("/start", JSON.stringify(identity))).status).toBe(
			409,
		);
		expect(run).not.toHaveBeenCalled();
	},
);
it("V4: existing transport has no UTC receipt or checkpoint wrapper", async () => {
	const c = createClockCloudChannel("P2.1x-v1", randomUUID());
	const pending = c.mirror("PREFIX", {});
	c.ack(ack(await c.next()));
	expect(await pending).toBeUndefined();
	c.abort();
});
it.each(["", "missing", "oversize", "state", "lost", "foreign", "expired"])(
	"V5: only the last confirmed seal carries proof, failure=%s",
	async (fault) => {
		const { request, identity } = await endpoint();
		const receipts = [];
		runner(receipts, fault);
		let result = await request("/start", JSON.stringify(identity));
		expect(run.mock.calls[0][3]).toEqual(identity);
		for (let seq = 1; seq <= 249; seq++) {
			const frame = result.data;
			expect(frame).toMatchObject({
				session: "P2.1x-v1",
				seq,
				bootId: identity.bootId,
				kind: seq === 1 ? "PREFIX" : "RELAY",
			});
			expect(frame.digest).toBe(frameDigest(frame));
			expect(receipts).toHaveLength(seq - 1);
			const time = at + 61000 + seq;
			vi.setSystemTime(time);
			const value = ack(frame);
			if (seq === 249 && fault === "lost") {
				vi.advanceTimersByTime(5000);
			}
			if (seq === 249 && fault === "foreign") value.bootId = randomUUID();
			if (seq === 249 && fault === "expired") vi.setSystemTime(at + 810000);
			result = await request("/next", JSON.stringify(value));
			if (seq === 249 && ["lost", "foreign", "expired"].includes(fault)) {
				expect(result.status).toBe(fault === "lost" ? 409 : 400);
				expect(receipts).toHaveLength(248);
				expect(run.mock.calls[0][1].aborted).toBe(true);
				return;
			}
			expect(receipts.at(-1)).toEqual({ ...value, ackAt: time });
		}
		if (fault) expect(result).toEqual({ status: 500, data: undefined });
		else {
			const { frame } = result.data;
			expect(result.data).toEqual({ frame, checkpoint });
			expect(frame.kind).toBe("SEAL");
			expect(frame.seq).toBe(250);
			expect(frame.data.trace).toEqual(trace);
			expect(frame.data.acks).toHaveLength(249);
			expect(frame.digest).toBe(frameDigest(frame));
		}
		expect((await request("/next")).status).toBe(409);
	},
);
