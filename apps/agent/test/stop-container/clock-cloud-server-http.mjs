import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
export const runtime = () => ({
	node: process.versions.node,
	platform: process.platform,
	arch: process.arch,
	bootId: randomUUID(),
});
export async function clockWall(run, signal, mirror, identity) {
	const root = mkdtempSync(join(tmpdir(), "clock-cloud-")),
		dir = join(root, "session");
	try {
		const result = await run(dir, signal, mirror, identity);
		const proof = identity ? result.proof : result;
		if (proof.mode !== "WALL" || proof.state.code !== "PASS")
			throw Error("MISMATCH");
		const trace = JSON.parse(
			readFileSync(join(dir, "clock-trace.json"), "utf8"),
		);
		if (trace.mode !== "WALL" || trace.traceHash !== proof.traceHash)
			throw Error("MISMATCH");
		if (!identity) return { trace };
		const { checkpoint } = result;
		if (
			!checkpoint ||
			typeof checkpoint !== "object" ||
			Array.isArray(checkpoint)
		)
			throw Error("MISMATCH");
		return { trace, checkpoint };
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
async function body(req, limit, parse) {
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
	const value = JSON.parse(bytes.toString("utf8"));
	if (parse) {
		const identity = parse(value);
		if (!bytes.equals(Buffer.from(JSON.stringify(identity))))
			throw Error("INVALID_BODY");
		return identity;
	}
	const { session, bootId, seq, digest } = value;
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
export function requireWallHost(host) {
	if (
		host.node !== "22.23.3" ||
		host.arch !== "x64" ||
		host.platform !== "linux" ||
		typeof globalThis.fetch !== "undefined"
	)
		throw Error("REFUSED");
}
export function clockHttpServer(host, channel, run, parse) {
	const controller = new AbortController();
	let identity, checkpoint;
	function guard() {
		controller.signal.throwIfAborted();
		if (identity && Date.now() >= identity.at + 810000) throw Error("EXPIRED");
	}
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
		timer = setTimeout(
			abort,
			identity ? Math.min(ms, identity.at + 810000 - Date.now()) : ms,
		);
		timer.unref();
	}
	async function produce() {
		try {
			const result = await run(controller.signal, channel.mirror, identity);
			guard();
			checkpoint = result.checkpoint;
			channel.seal(result.trace);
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
				const value = await body(
					req,
					start && !parse ? 0 : 4096,
					start ? parse : undefined,
				);
				if (start) identity = value;
				guard();
				if (!start) channel.ack(value);
				invalid = false;
				arm(260000);
				const next = channel.next();
				if (start) void produce();
				const frame = await next;
				guard();
				const seal = frame.kind === "SEAL";
				res.once("finish", () => {
					busy = false;
					if (ended) return;
					if (seal) {
						ended = true;
						clearTimeout(timer);
					} else arm(5000);
				});
				reply(res, seal && identity ? { frame, checkpoint } : frame);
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
export function listen(server) {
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
