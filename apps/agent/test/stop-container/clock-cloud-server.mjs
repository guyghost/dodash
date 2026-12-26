import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runDurableMarketClock } from "../../scripts/paper-stop-market-clock-runner.mjs";
import { createClockCloudChannel } from "./clock-cloud-wire.mjs";

const WALL = "P2.1x-v1",
	INJECTED = "P2.1x-injected-v1";
const runtime = () => ({
	node: process.versions.node,
	platform: process.platform,
	arch: process.arch,
	bootId: randomUUID(),
});
async function wall(signal, mirror) {
	const root = mkdtempSync(join(tmpdir(), "clock-cloud-")),
		dir = join(root, "session");
	try {
		const proof = await runDurableMarketClock(dir, signal, mirror);
		if (proof.mode !== "WALL" || proof.state.code !== "PASS")
			throw Error("MISMATCH");
		const trace = JSON.parse(
			readFileSync(join(dir, "clock-trace.json"), "utf8"),
		);
		if (trace.mode !== "WALL" || trace.traceHash !== proof.traceHash)
			throw Error("MISMATCH");
		return trace;
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
async function body(req, limit) {
	const length = req.headers["content-length"];
	if (req.headers["content-encoding"] !== undefined || Number(length) > limit)
		throw Error("INVALID_BODY");
	let size = 0;
	const chunks = [];
	for await (const chunk of req.iterator({ destroyOnReturn: false })) {
		size += chunk.length;
		if (size > limit) throw Error("INVALID_BODY");
		chunks.push(chunk);
	}
	const bytes = Buffer.concat(chunks);
	if (!limit) return;
	const { session, bootId, seq, digest } = JSON.parse(bytes.toString("utf8"));
	const ack = { session, bootId, seq, digest };
	if (!bytes.equals(Buffer.from(JSON.stringify(ack))))
		throw Error("INVALID_BODY");
	return ack;
}
function reply(res, data) {
	const text = JSON.stringify(data),
		size = Buffer.byteLength(text);
	if (size > 2 * 1024 * 1024) throw Error("INVALID_FRAME");
	res
		.writeHead(200, {
			"content-type": "application/json",
			"content-length": size,
			"cache-control": "no-store",
		})
		.end(text);
}
// There is no request option to select the clock, session, or portfolio. The
// injected identity can only be constructed by a local import, never by HTTP.
export function createClockCloudServer({ session = WALL, run = wall } = {}) {
	const host = runtime();
	if (
		run === wall
			? session !== WALL ||
				host.node !== "22.23.3" ||
				host.arch !== "x64" ||
				host.platform !== "linux" ||
				typeof globalThis.fetch !== "undefined"
			: session !== INJECTED || typeof run !== "function"
	)
		throw Error("REFUSED");
	const controller = new AbortController(),
		channel = createClockCloudChannel(session, host.bootId);
	let used = false,
		busy = false,
		ended = false,
		timer;
	function abort() {
		clearTimeout(timer);
		if (ended) return;
		ended = true;
		controller.abort();
		channel.abort();
	}
	function arm(ms) {
		clearTimeout(timer);
		timer = setTimeout(abort, ms);
		timer.unref();
	}
	async function produce() {
		try {
			const trace = await run(controller.signal, channel.mirror);
			channel.seal(trace);
		} catch {
			abort();
		}
	}
	const server = createServer(
		{ requestTimeout: 5000, headersTimeout: 5000 },
		async (req, res) => {
			if (req.method === "GET" && req.url === "/health")
				return reply(res, host);
			const start = req.url === "/start";
			if (req.method !== "POST" || (!start && req.url !== "/next"))
				return res.writeHead(403).end();
			if (ended || busy || (start ? used : !used))
				return res.writeHead(409).end();
			// Reserve synchronously; invalid POSTs and interrupted replies never rearm.
			busy = true;
			used = true;
			res.once("close", () => {
				if (!res.writableFinished) abort();
			});
			arm(5000);
			let invalid = true;
			try {
				const ack = await body(req, start ? 0 : 4096);
				controller.signal.throwIfAborted();
				if (!start) channel.ack(ack);
				invalid = false;
				arm(260000);
				const next = channel.next();
				if (start) void produce();
				const frame = await next;
				controller.signal.throwIfAborted();
				const seal = frame.kind === "SEAL";
				res.once("finish", () => {
					busy = false;
					if (ended) return;
					if (seal) {
						ended = true;
						clearTimeout(timer);
					} else arm(5000);
				});
				reply(res, frame);
			} catch {
				abort();
				if (!res.destroyed && !res.headersSent)
					res.writeHead(invalid ? 400 : 500, { connection: "close" }).end();
			}
		},
	);
	server.once("close", abort);
	return server;
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	if (process.argv.length !== 2) throw Error("REFUSED");
	const server = createClockCloudServer();
	const shutdown = () => {
		server.close();
		server.closeAllConnections();
		setTimeout(() => process.exit(2), 1500).unref();
	};
	process.once("SIGINT", shutdown);
	process.once("SIGTERM", shutdown);
	setTimeout(shutdown, 1198000).unref();
	server.listen(8080, "0.0.0.0");
}
