import { channel } from "node:diagnostics_channel";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import {
	earlyEndpoint,
	earlyHead,
	earlyIdentity,
} from "./early-engine-wire.mjs";
import { check, decode, economicErrors, limit, reply } from "./wire.mjs";

const path = new URL(earlyEndpoint).pathname;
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

// One C child and its own indicator workers per lane. Loss between calls is
// terminal too: revoke the whole family instead of silently forking a new one.
function spawnLane(lost) {
	const forks = channel("child_process");
	let child;
	const capture = ({ process }) => {
		child = process;
	};
	forks.subscribe(capture);
	try {
		const native = createAutonomousEngine();
		if (!child?.connected) {
			void native.close();
			throw Error("UNCERTAIN");
		}
		child.once("disconnect", lost);
		return native;
	} finally {
		forks.unsubscribe(capture);
	}
}

// Separate binary from the original /v1 server. A single immutable session is
// pinned on the first frame; lanes never consume one another's native results.
export function createEarlyEngineServer() {
	check(typeof globalThis.fetch === "undefined", "INVALID_CONFIG");
	let binding,
		stopped = false;
	const lanes = new Map();
	function stop() {
		if (stopped) return;
		stopped = true;
		for (const lane of lanes.values()) void lane.native?.close();
	}
	const server = createServer(
		{ requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 4096 },
		async (req, res) => {
			if (req.method !== "POST" || req.url !== path)
				return res.writeHead(403, { connection: "close" }).end();
			if (stopped) return res.writeHead(409, { connection: "close" }).end();
			let frame;
			res.once("close", () => {
				if (!res.writableFinished) stop();
			});
			try {
				const input = await readFrame(req);
				check(!stopped, "STOP");
				binding ??= earlyIdentity(input);
				const lane = lanes.get(input.lane) ?? {
					head: earlyHead(binding, input.lane),
				};
				frame = lane.head.reserve(input.kind, input.data);
				check(JSON.stringify(frame) === JSON.stringify(input));
				lanes.set(input.lane, lane);
				lane.native ??= spawnLane(stop);
				res.writeHead(200, {
					"content-type": "application/json",
					"cache-control": "no-store",
				});
				res.flushHeaders();
				let result;
				if (frame.kind === "CANDIDATE")
					lane.candidate = result = await lane.native.candidate(frame.data);
				else if (frame.kind === "BOOK")
					result = await lane.native.book(frame.data);
				else {
					result = await lane.native.publish(lane.candidate);
					lane.candidate = null;
				}
				check(!stopped, "STOP");
				lane.head.accept(frame, result);
				const unchanged = frame.kind === "BOOK" && result.fill === null;
				const text = JSON.stringify(
					reply(frame, unchanged ? { unchanged: frame.parentHash } : result),
				);
				check(Buffer.byteLength(text) <= limit);
				res.end(text);
			} catch (error) {
				stop();
				if (res.destroyed || res.writableEnded) return;
				if (!res.headersSent) res.writeHead(400, { connection: "close" }).end();
				else
					res.end(
						JSON.stringify(
							reply(
								frame,
								null,
								economicErrors.has(error?.message)
									? error.message
									: "INVALID_STEP",
							),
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
	const server = createEarlyEngineServer();
	function shutdown() {
		server.close();
		server.closeAllConnections();
		setTimeout(() => process.exit(2), 1500).unref();
	}
	process.once("SIGINT", shutdown);
	process.once("SIGTERM", shutdown);
	server.listen(8080, "0.0.0.0");
}
