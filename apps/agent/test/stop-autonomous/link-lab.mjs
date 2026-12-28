import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLinkClient } from "./link-client.mjs";
import { createLinkCredentials } from "./link-tls.mjs";
import { syntheticNetwork } from "./network-fixture.mjs";

// A fresh child and private directory per scenario. Only the ephemeral
// loopback port and test controls are exchanged with the parent here.
function spawnOrigin() {
	const child = fork(new URL("./link-child.mjs", import.meta.url), [], {
		execArgv: ["--no-experimental-fetch"],
		env: {},
		stdio: ["ignore", "ignore", "inherit", "ipc"],
	});
	let pending,
		closed = false;
	const exited = new Promise((resolve) => {
		function end() {
			closed = true;
			pending?.reject(Error("UNCERTAIN"));
			resolve();
		}
		// With an explicitly disconnected IPC pipe, Node need not emit close.
		child.once("exit", end);
		child.on("error", () => {
			if (child.pid === undefined) end();
			else pending?.reject(Error("UNCERTAIN"));
		});
	});
	child.on("message", (message) => {
		if (message.error) pending?.reject(Error(message.error));
		else pending?.resolve(message);
	});
	async function control(input) {
		if (pending || closed || !child.connected) throw Error("UNCERTAIN");
		const request = Promise.withResolvers();
		pending = request;
		const timer = setTimeout(() => request.reject(Error("EXPIRED")), 10000);
		try {
			child.send(input, (error) => {
				if (error) request.reject(Error("UNCERTAIN"));
			});
			return await request.promise;
		} finally {
			clearTimeout(timer);
			pending = null;
		}
	}
	async function close() {
		if (!closed && child.connected) child.disconnect();
		const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
		try {
			await exited;
		} finally {
			clearTimeout(timer);
		}
	}
	return { control, close, pid: child.pid };
}
export async function openLinkLab({
	slot,
	skewMs = 0,
	offset = skewMs,
	fault = "NONE",
	ttlMs = 60000,
}) {
	if (
		!Number.isSafeInteger(slot) ||
		!Number.isSafeInteger(ttlMs) ||
		ttlMs < 1 ||
		ttlMs > 60000
	)
		throw Error("INVALID_CONFIG");
	const dir = await mkdtemp(join(tmpdir(), "paper-link-"));
	const file = join(dir, "collector.sqlite");
	let child,
		collector,
		ownerTime = slot;
	async function close() {
		try {
			return await collector?.close();
		} finally {
			try {
				await child?.close();
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		}
	}
	try {
		const { server, client, peerHash } = await createLinkCredentials(dir);
		const { routeHash } = syntheticNetwork(skewMs).proof;
		const identity = Object.freeze({
			session: randomBytes(32).toString("hex"),
			generation: 1,
			routeHash,
		});
		const watchUntil = slot + 60000;
		const now = () => ownerTime;
		child = spawnOrigin();
		const { port } = await child.control({
			file,
			server,
			identity,
			start: slot + offset,
			skewMs,
			watchUntil,
			fault,
			ttlMs,
		});
		collector = createLinkClient({
			identity,
			client,
			port,
			peerHash,
			now,
			skewMs,
			watchUntil,
		});
		return Object.freeze({
			collector,
			now,
			close,
			file,
			pid: child.pid,
			status: () => child.control({ type: "STATUS" }),
			release: () => child.control({ type: "RELEASE" }),
			async advance(at, remote = at + offset) {
				if (!Number.isSafeInteger(at) || at < ownerTime)
					throw Error("INVALID_TIME");
				await child.control({ type: "ADVANCE", now: remote });
				ownerTime = at;
			},
		});
	} catch (error) {
		await close();
		throw error;
	}
}
