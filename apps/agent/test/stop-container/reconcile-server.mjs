import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { computeRestoreStep } from "../../scripts/paper-stop-collector-engine.mjs";
import { syntheticCollectorResponses } from "../../scripts/paper-stop-collector-fixture.mjs";
import { settleReconciliation } from "./reconcile-settlement.mjs";
import { advanceReconciliation } from "./reconcile-step.mjs";

const bootId = randomUUID();
const runtime = {
	node: process.version,
	platform: process.platform,
	arch: process.arch,
	bootId,
};
const start = Date.UTC(2026, 11, 23, 12, 1);
const maxBytes = 1024 * 1024;
async function readBody(req) {
	if (
		req.headers["content-encoding"] !== undefined ||
		Number(req.headers["content-length"] ?? 0) > maxBytes
	)
		throw Error("INVALID_BODY");
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > maxBytes) throw Error("INVALID_BODY");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}
function decode(body) {
	try {
		return JSON.parse(body);
	} catch {
		throw Error("INVALID_BODY");
	}
}
async function restore(revision, raw) {
	if (revision === 12 && raw !== "") throw Error("INVALID_BODY");
	const responses = syntheticCollectorResponses(revision, start);
	const t = performance.now();
	const { snapshot, ...result } = await computeRestoreStep(
		revision,
		revision === 12 ? null : raw,
		responses,
	);
	return {
		proof: {
			scenario: "P2.1k",
			...runtime,
			revision,
			...result,
			elapsedMs: performance.now() - t,
		},
		snapshot,
	};
}
async function resume(raw) {
	const pair = decode(raw);
	if (
		typeof pair?.control !== "string" ||
		typeof pair.crossing !== "string" ||
		Object.keys(pair).length !== 2
	)
		throw Error("INVALID_BODY");
	const control = await advanceReconciliation("control", pair.control);
	const crossing = await advanceReconciliation("crossing", pair.crossing);
	return { ...runtime, control, crossing };
}

// Only the boot that completed /13 can accept one additional request. Reserve
// before reading any body; neither a timeout nor a failed request rearms it.
let used = false;
let pending = null;
setTimeout(() => process.exit(2), 285000).unref();
createServer(async (req, res) => {
	const path = req.url;
	if (req.method === "GET" && path === "/health")
		return res.writeHead(200).end("ok");
	if (req.method !== "POST" || !["/12", "/13", "/14", "/settle"].includes(path))
		return res.writeHead(403).end();
	if (path === "/settle" ? !pending : used) return res.writeHead(409).end();
	const prior = pending;
	pending = null;
	used = true;
	try {
		const raw = await readBody(req);
		let result;
		if (path === "/settle") {
			const exit = decode(raw);
			const crossing = settleReconciliation(
				"crossing",
				prior.raw12,
				prior.raw13,
				exit,
			);
			const control = settleReconciliation(
				"control",
				prior.raw12,
				prior.raw13,
				null,
			);
			result = { bootId, control, crossing };
		} else if (path === "/14") result = await resume(raw);
		else result = await restore(path === "/12" ? 12 : 13, raw);
		const body = JSON.stringify(result);
		const size = Buffer.byteLength(body);
		if (size > 2 * maxBytes) throw Error("INVALID_RESPONSE");
		res.writeHead(200, {
			"content-type": "application/json",
			"content-length": size,
			"cache-control": "no-store",
			connection: "close",
		});
		if (path === "/13")
			res.once("finish", () => {
				pending = { raw12: raw, raw13: result.snapshot };
			});
		res.end(body);
	} catch (error) {
		const invalid = [
			"INVALID_BODY",
			"INVALID_SNAPSHOT",
			"INVALID_SETTLEMENT",
		].includes(error?.message);
		res.writeHead(invalid ? 400 : 500).end();
	}
}).listen(8080, "0.0.0.0");
