import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import {
	check,
	decode,
	economicErrors,
	identity,
	limit,
	reply,
	wireHead,
} from "./wire.mjs";

async function readFrame(req) {
	check(
		req.headers["content-type"] === "application/json" &&
			!req.headers["content-encoding"] &&
			Number(req.headers["content-length"] ?? 0) <= limit,
	);
	const parts = [];
	let size = 0;
	for await (const part of req.iterator({ destroyOnReturn: false })) {
		size += part.length;
		check(size <= limit);
		parts.push(part);
	}
	return decode(Buffer.concat(parts));
}
function send(res, envelope) {
	const text = JSON.stringify(envelope);
	check(Buffer.byteLength(text) <= limit);
	res.end(text);
}

// One private port, one owner from the first request, one native prefix from
// zero. Loss of a request or result is terminal, never a request to retry it.
export function createEngineServer() {
	check(typeof globalThis.fetch === "undefined", "INVALID_CONFIG");
	let engine,
		head,
		candidate,
		stopped = false;
	function stop() {
		stopped = true;
		return engine?.close();
	}
	const server = createServer(
		{ requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 4096 },
		async (req, res) => {
			if (req.method !== "POST" || req.url !== "/v1")
				return res.writeHead(403, { connection: "close" }).end();
			if (stopped) return res.writeHead(409, { connection: "close" }).end();
			let frame;
			res.once("close", () => {
				if (!res.writableFinished) void stop();
			});
			try {
				const input = await readFrame(req);
				check(!stopped, "STOP");
				head ??= wireHead(identity(input), input.generation);
				const expected = head.reserve(input.kind, input.data);
				check(JSON.stringify(expected) === JSON.stringify(input));
				frame = expected;
				engine ??= createAutonomousEngine();
				res.writeHead(200, {
					"content-type": "application/json",
					"cache-control": "no-store",
				});
				res.flushHeaders();
				let result;
				if (frame.kind === "CANDIDATE") {
					candidate = result = await engine.candidate(frame.data);
				} else if (frame.kind === "BOOK")
					result = await engine.book(frame.data);
				else {
					result = await engine.publish(candidate);
					candidate = null;
				}
				check(!stopped, "STOP");
				head.accept(frame, result);
				// A miss is a checked no-op. Do not copy all 800 candles across
				// the private link up to 69,120 times per day.
				const unchanged = frame.kind === "BOOK" && result.fill === null;
				send(
					res,
					reply(frame, unchanged ? { unchanged: frame.parentHash } : result),
				);
			} catch (error) {
				void stop();
				if (res.destroyed || res.writableEnded) return;
				if (!frame || !res.headersSent)
					res.writeHead(400, { connection: "close" }).end();
				else
					send(
						res,
						reply(
							frame,
							null,
							economicErrors.has(error?.message)
								? error.message
								: "INVALID_STEP",
						),
					);
			}
		},
	);
	server.maxConnections = 6;
	server.setTimeout(52000);
	server.once("close", stop);
	return server;
}

if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	check(
		process.argv.length === 2 &&
			process.platform === "linux" &&
			process.arch === "x64" &&
			process.versions.node === "22.23.3" &&
			process.getuid() !== 0,
		"INVALID_CONFIG",
	);
	const server = createEngineServer();
	function shutdown() {
		server.close();
		server.closeAllConnections();
		setTimeout(() => process.exit(2), 1500).unref();
	}
	process.once("SIGINT", shutdown);
	process.once("SIGTERM", shutdown);
	server.listen(8080, "0.0.0.0");
}
