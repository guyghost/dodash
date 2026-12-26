import { createRequire } from "node:module";
import { join } from "node:path";
import { clockCloudPort } from "./clock-cloud-port.mjs";

const requireTool = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
);
const { Miniflare, convertV4MiniflareOptions } = requireTool("miniflare");
const { build } = requireTool("esbuild");

export async function runClockCloud(root, session, backend, progress) {
	const { outputFiles } = await build({
		absWorkingDir: import.meta.dirname,
		entryPoints: ["clock-cloud-worker.mjs"],
		format: "esm",
		target: "es2022",
		bundle: true,
		external: ["node:*", "cloudflare:workers"],
		write: false,
	});
	const port = clockCloudPort(backend, progress);
	const storage = join(root, "storage");
	let mf;
	async function open(writable) {
		await mf?.dispose();
		const options = convertV4MiniflareOptions({
			workers: [
				{
					name: "clock-cloud",
					modules: true,
					script: outputFiles[0].text,
					compatibilityDate: "2026-12-22",
					compatibilityFlags: ["nodejs_compat"],
					bindings: { SESSION: session },
					durableObjects: {
						PROBE: { className: "ClockCloudProbe", useSQLite: true },
					},
					serviceBindings: {
						LOCAL: writable
							? port.handle
							: () => {
									throw Error("CLOSED");
								},
					},
					outboundService: () => {
						throw Error("REFUSED");
					},
				},
			],
			durableObjectsPersist: storage,
		});
		mf = new Miniflare({ ...options, resourcePersistencePath: storage });
		const ns = await mf.getDurableObjectNamespace("PROBE");
		return ns.get(ns.idFromName(session));
	}
	try {
		const stub = await open(true);
		if (
			(await mf.dispatchFetch("http://local/start", { method: "POST" }))
				.status !== 403
		)
			throw Error("UNSAFE");
		// RPC objects are proxies invalidated when the runtime is closed.
		const { code, seq } = await stub.probe();
		const verdict = { code, seq };
		if (!port.stopped()) throw Error("SHUTDOWN_FAILED");
		const first = await stub.proof();
		const reader = await open(false);
		if (first !== (await reader.proof())) throw Error("MISMATCH");
		return { verdict, posts: port.posts(), proof: JSON.parse(first) };
	} finally {
		try {
			await port.destroy();
		} finally {
			await mf?.dispose();
		}
	}
}
