import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { STOP_DAY } from "@dodash/models";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { identity, reply, wireHead } from "./wire.mjs";

const tool = createRequire(createRequire(import.meta.url).resolve("wrangler"));
const { Miniflare, convertV4MiniflareOptions } = tool("miniflare");
const { build } = tool("esbuild");
export async function workerBytes(name) {
	const { outputFiles } = await build({
		absWorkingDir: import.meta.dirname,
		entryPoints: [`${name}.mjs`],
		format: "esm",
		target: "es2022",
		bundle: true,
		external: ["node:*", "cloudflare:workers"],
		write: false,
	});
	return outputFiles[0].text;
}
async function worker(name, storage, script, serviceBindings, check) {
	const bench = name === "local";
	const bindings = bench
		? {}
		: { VERSION: { id: "local-only" }, IMAGE: "local-only" };
	const options = convertV4MiniflareOptions({
		workers: [
			{
				name,
				modules: true,
				script,
				compatibilityDate: "2026-12-22",
				compatibilityFlags: ["nodejs_compat"],
				bindings,
				serviceBindings,
				durableObjects: {
					OWNER: {
						className: bench ? "Bench" : "AutonomousOwner",
						useSQLite: true,
					},
				},
				outboundService: () => {
					throw Error("UNSAFE");
				},
			},
		],
		durableObjectsPersist: storage,
	});
	const mf = new Miniflare({ ...options, resourcePersistencePath: storage });
	try {
		for (const method of ["GET", "POST"])
			assert.equal(
				(await mf.dispatchFetch("http://local/start", { method })).status,
				403,
			);
		const ns = await mf.getDurableObjectNamespace("OWNER");
		return await check(ns.get(ns.idFromName("SIM-PAPER")));
	} finally {
		await mf.dispose();
	}
}
export async function rehearseWorker(dir, artifacts) {
	for (const name of ["rollback", "dormant"])
		await worker(
			name,
			join(dir, name),
			artifacts?.[name] ?? (await workerBytes(name)),
			{},
			async (stub) => {
				if (name === "dormant")
					assert.deepEqual(JSON.parse(await stub.inspectDormant()), {
						version: "local-only",
						image: "local-only",
						alarm: null,
						running: null,
					});
			},
		);
	const fixture = autonomousRequest(
		STOP_DAY.startAt,
		() => STOP_DAY.firstDueAt,
	);
	const engine = createAutonomousEngine();
	let step, head, bookHash;
	const ports = {
		MARKET: async (request) => {
			const result = await fixture("https://api.hyperliquid.xyz/info", {
				credentials: "omit",
				method: request.method,
				redirect: "error",
				body: await request.text(),
			});
			return new Response(result.body);
		},
		COMPUTE: async (request) => {
			const input = await request.json();
			head ??= wireHead(identity(input), 1);
			const frame = head.reserve(input.kind, input.data);
			assert.deepEqual(input, frame);
			let result;
			if (input.kind === "CANDIDATE")
				step = result = await engine.candidate(input.data);
			else {
				assert.equal(input.kind, "PUBLISH");
				result = await engine.publish(step);
				bookHash = digest(result);
			}
			head.accept(frame, result);
			return Response.json(reply(frame, result, null));
		},
	};
	try {
		const script = await workerBytes("workerd-fixture");
		const result = await worker(
			"local",
			join(dir, "local"),
			script,
			ports,
			async (stub) => JSON.parse(await stub.probe()),
		);
		assert.ok(result.fragmented > 1);
		assert.deepEqual(result, {
			first: "SCHEDULED",
			duplicate: "DUPLICATE",
			early: "DUPLICATE",
			next: "SCHEDULED",
			calls: 4,
			destroys: 1,
			stop: "STOPPED",
			fragmented: result.fragmented,
			armed: true,
			cleared: true,
			revision: 1,
			confirmed: true,
			unchanged: true,
			code: "STOP",
			bookHash,
		});
		return { scriptHash: digest(script), ...result };
	} finally {
		await engine.close();
	}
}
