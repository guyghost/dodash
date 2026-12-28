import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { createLinkOrigin } from "./link-origin.mjs";
import { listenLink } from "./link-tls.mjs";
import { decodeCommand, encodeReply, normalizeLinkCode } from "./link-wire.mjs";

// IPC only drives test time, faults and teardown. No reservation, reading,
// response payload or confirmation of a remote STOP can travel over IPC.
async function serve({
	file,
	server,
	identity,
	start,
	skewMs,
	watchUntil,
	fault,
	ttlMs,
}) {
	const db = new DatabaseSync(file);
	let listener,
		timer,
		origin,
		at = start;
	const release = Promise.withResolvers();
	const commands = { RESERVE: 0, READ: 0, STOP: 0 };
	let sent = 0;
	const until = performance.now() + ttlMs;
	try {
		origin = createLinkOrigin({
			db,
			identity,
			skewMs,
			now: () => (performance.now() >= until ? Math.max(at, watchUntil) : at),
			watchUntil,
			onSend() {
				sent++;
			},
			async afterSend(a, signal) {
				if (fault === "RATE_LIMIT") throw Error("RATE_LIMIT");
				if (
					fault === "HOLD" ||
					(fault === "HOLD_SOL" &&
						a.family === "CANDLE" &&
						a.productId === "SOL-USD")
				) {
					signal.throwIfAborted();
					signal.addEventListener("abort", release.resolve, { once: true });
					try {
						await release.promise;
						signal.throwIfAborted();
					} finally {
						signal.removeEventListener("abort", release.resolve);
					}
				}
			},
		});
		async function handle(bytes) {
			let body;
			try {
				body = decodeCommand(identity, bytes);
				commands[body.type]++;
				const result = await origin.handle(body);
				if (fault === `DROP_${body.type}`) return null;
				if (fault === "BAD_MARKET" && result.type === "RECEIVED")
					return encodeReply(identity, bytes, {
						...result,
						bytes: Buffer.from("[]"),
					});
				return encodeReply(identity, bytes, result);
			} catch (error) {
				const code = origin.stop(normalizeLinkCode(error.message));
				if (!body) throw Error("MISMATCH");
				return encodeReply(identity, bytes, { type: "ERROR", code });
			}
		}
		listener = await listenLink(server, handle);
		// Even a frozen scenario clock or a disconnected control channel cannot
		// keep this fixture serving indefinitely.
		timer = setTimeout(() => origin.stop("WATCH_LOST"), ttlMs);
		process.send({ port: listener.port });
		while (process.connected) {
			const [{ type, now }] = await Promise.race([
				once(process, "message"),
				shutdown,
			]);
			if (type === "CLOSE") break;
			if (type === "ADVANCE" && Number.isSafeInteger(now) && now >= at)
				at = now;
			else if (type === "RELEASE") release.resolve();
			else if (type !== "STATUS") throw Error("INVALID_TIME");
			if (at + skewMs >= watchUntil) origin.stop("WATCH_LOST");
			process.send({ commands, sent, store: origin.inspect() });
		}
	} finally {
		clearTimeout(timer);
		try {
			origin?.stop("STOP");
		} finally {
			release.resolve();
			try {
				await listener?.close();
			} finally {
				db.close();
			}
		}
	}
}
const shutdown = once(process, "disconnect").then(() => [{ type: "CLOSE" }]);
try {
	const [options] = await Promise.race([once(process, "message"), shutdown]);
	if (options.type !== "CLOSE") await serve(options);
} catch (error) {
	if (process.connected)
		process.send({ error: normalizeLinkCode(error.message) });
	process.exitCode = 1;
} finally {
	if (process.connected) process.disconnect();
}
