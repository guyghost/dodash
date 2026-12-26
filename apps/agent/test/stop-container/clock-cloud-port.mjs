import { once } from "node:events";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { clockSimulation } from "../../scripts/paper-stop-market-clock-injected.mjs";
import { runInjectedMarketClock } from "../../scripts/paper-stop-market-clock-runner.mjs";
import { T } from "../../scripts/paper-stop-market-relay-fixture.mjs";
import { computeMarketWindow } from "../../scripts/paper-stop-market-window-engine.mjs";
import { windowCandles } from "../../scripts/paper-stop-market-window-fixture.mjs";
import { createClockCloudServer } from "./clock-cloud-server.mjs";

// Also sent as source to a persistent docker exec client. The container has
// no network interface except loopback. A failed POST is never retried.
export async function requestClockPort(port, path, body) {
	const { request } = await import("node:http");
	const health = path === "health";
	if (
		!["health", "start", "next"].includes(path) ||
		Buffer.byteLength(body) > 4096
	)
		throw Error("INVALID_REQUEST");
	for (let attempt = 0; ; attempt++) {
		try {
			const res = await new Promise((resolve, reject) => {
				const req = request(
					{
						host: "127.0.0.1",
						port,
						path: `/${path}`,
						method: health ? "GET" : "POST",
						headers: { "content-length": Buffer.byteLength(body) },
					},
					resolve,
				);
				req.on("error", reject);
				req.setTimeout(265000, () => req.destroy(Error("EXPIRED")));
				req.end(body);
			});
			const parts = [];
			let bytes = 0;
			for await (const part of res) {
				bytes += part.length;
				if (bytes > 2097152) throw Error("INVALID_FRAME");
				parts.push(part);
			}
			return {
				status: res.statusCode,
				text: Buffer.concat(parts).toString("utf8"),
			};
		} catch (e) {
			if (!health || attempt >= 19 || e.code !== "ECONNREFUSED") throw e;
			await new Promise((resolve) => setTimeout(resolve, 150));
		}
	}
}

export function injectedPort(root) {
	const dir = join(root, "ephemeral");
	let server;
	async function run(signal, mirror) {
		mkdirSync(dir, { mode: 0o700 });
		await computeMarketWindow(T + 60000, windowCandles(T + 60000, 12), dir);
		const proof = await runInjectedMarketClock(
			dir,
			clockSimulation(),
			signal,
			mirror,
		);
		if (proof.state.code !== "PASS") throw Error("MISMATCH");
		return JSON.parse(readFileSync(join(dir, "clock-trace.json"), "utf8"));
	}
	return {
		async launch() {
			server = createClockCloudServer({ session: "P2.1x-injected-v1", run });
			server.listen(0, "127.0.0.1");
			await once(server, "listening");
		},
		send: (path, body) => requestClockPort(server.address().port, path, body),
		async destroy() {
			if (server?.listening) {
				const closed = once(server, "close");
				server.close();
				server.closeAllConnections();
				await closed;
			}
			rmSync(dir, { force: true, recursive: true });
		},
	};
}

// Miniflare service binding, not a network route. Never accept an arbitrary URL.
export function clockCloudPort(backend, progress) {
	let started = false,
		stopped = false,
		posts = 0;
	async function destroy() {
		if (!stopped) {
			await backend.destroy();
			stopped = true;
		}
	}
	async function handle(request) {
		const path = new URL(request.url).pathname.slice(1);
		if (
			request.url !== `http://local/${path}` ||
			request.method !== (path === "health" ? "GET" : "POST") ||
			stopped
		)
			return new Response(null, { status: 403 });
		if (path === "launch" && !started) {
			started = true;
			await backend.launch();
			return Response.json({ started: true });
		}
		if (!started) return new Response(null, { status: 409 });
		if (path === "destroy") {
			await destroy();
			return Response.json({ destroyed: true });
		}
		if (path !== "health") {
			if (path !== (posts === 0 ? "start" : "next") || posts >= 250)
				return new Response(null, { status: 409 });
			posts++;
		}
		const { status, text } = await backend.send(path, await request.text());
		progress?.({ path, posts, status });
		return new Response(text, { status });
	}
	return { handle, destroy, stopped: () => stopped, posts: () => posts };
}
