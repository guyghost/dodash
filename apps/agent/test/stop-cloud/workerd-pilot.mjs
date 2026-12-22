import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runStopPilot } from "./pilot.mjs";
import { verifiedRelayConfig } from "./workerd-delivery.mjs";

export async function withPilotRelay(io, step) {
	if (process.versions.node.split(".")[0] !== "22")
		throw Error("NODE_22_REQUIRED");
	const { config, sha256 } = verifiedRelayConfig();
	const require = createRequire(import.meta.url);
	const { Miniflare } = require(
		require.resolve("miniflare", { paths: [require.resolve("wrangler")] }),
	);
	const root = mkdtempSync(join(tmpdir(), "paper-pilot-"));
	let mf;
	try {
		mf = new Miniflare({
			resourcePersistencePath: root,
			workers: [{ config }],
		});
		const ns = await mf.getDurableObjectNamespace("STOP_CLOUD");
		const stub = (id) => ns.get(ns.idFromName(id));
		const plain = (v) => JSON.parse(JSON.stringify(v));
		const transport = {
			snapshot: async (id) => plain(await stub(id).snapshot()),
			append: async (id, seq, event) =>
				plain(await stub(id).append(seq, event)),
		};
		const result = await runStopPilot(io, transport, step);
		return { node: process.version, bundleSha256: sha256, ...result };
	} finally {
		try {
			await mf?.dispose();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}
}
if (import.meta.main) {
	try {
		if (process.argv.length !== 3 || process.argv[2] !== "--public-once")
			throw Error("INVALID_COMMAND");
		const result = await withPilotRelay({
			now: Date.now,
			sleep,
			request: fetch,
		});
		console.log(JSON.stringify(result, null, 2));
		if (result.status === "RATE_LIMIT") process.exitCode = 2;
	} catch (error) {
		const code = [
			"INVALID_COMMAND",
			"NODE_22_REQUIRED",
			"OUTSIDE_WINDOW",
			"INVALID_GRID",
			"SOURCE_UNAVAILABLE",
			"INVALID_STEP",
			"EXPIRED",
			"INVALID_POSITION",
			"CLOCK_REGRESSION",
			"INVALID_OBSERVATION",
			"INVALID_REQUEST",
			"REMOTE_DIVERGENCE",
			"RATE_LIMIT",
		].includes(error.message)
			? error.message
			: "REFUSED";
		console.log(JSON.stringify({ status: "FAILED", code }));
		process.exitCode = 1;
	}
}
