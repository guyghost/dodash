import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { computeRestoreStep } from "../../scripts/paper-stop-collector-engine.mjs";
import { syntheticCollectorResponses } from "../../scripts/paper-stop-collector-fixture.mjs";

const bootId = randomUUID();
const start = Date.UTC(2026, 11, 23, 12, 1);
const maxBytes = 1024 * 1024;
async function readSnapshot(input) {
	let bytes = 0;
	const chunks = [];
	for await (const chunk of input) {
		bytes += chunk.length;
		if (bytes > maxBytes) throw Error("INVALID_SNAPSHOT");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}
async function run(revision, source) {
	const prior = revision === 13 ? await readSnapshot(source) : null;
	const responses = syntheticCollectorResponses(revision, start);
	const t = performance.now();
	const { snapshot, ...result } = await computeRestoreStep(
		revision,
		prior,
		responses,
	);
	return JSON.stringify({
		proof: {
			scenario: "P2.1k",
			node: process.version,
			platform: process.platform,
			arch: process.arch,
			bootId,
			revision,
			...result,
			elapsedMs: performance.now() - t,
		},
		snapshot,
	});
}
// Absolute process deadline, including an idle or interrupted request.
setTimeout(() => process.exit(2), 285000).unref();
const args = process.argv.slice(2);
if (args.length) {
	try {
		if (args.length !== 1 || !["--12", "--13"].includes(args[0]))
			throw Error("INVALID_COMMAND");
		// stdout is the private result channel; no snapshot in diagnostics.
		process.stdout.write(
			await run(args[0] === "--12" ? 12 : 13, process.stdin),
		);
	} catch {
		process.exitCode = 1;
	}
} else {
	// Ending a response does not confirm durable receipt. Keep listening, but
	// never rearm: only the controller or the absolute deadline stops this boot.
	let used = false;
	const server = createServer(async (req, res) => {
		if (req.method === "GET" && req.url === "/health")
			return res.writeHead(200).end("ok");
		const revision = req.url === "/12" ? 12 : req.url === "/13" ? 13 : null;
		if (req.method !== "POST" || !revision) return res.writeHead(403).end();
		if (used) return res.writeHead(409).end();
		used = true;
		try {
			const size = Number(req.headers["content-length"] ?? 0);
			if (
				size > maxBytes ||
				req.headers["content-encoding"] ||
				(revision === 12 && (size || (await readSnapshot(req)) !== ""))
			)
				return res.writeHead(400).end();
			const body = await run(revision, req);
			res
				.writeHead(200, {
					"content-type": "application/json",
					"content-length": Buffer.byteLength(body),
					"cache-control": "no-store",
					connection: "close",
				})
				.end(body);
		} catch (error) {
			res.writeHead(error?.message === "INVALID_SNAPSHOT" ? 400 : 500).end();
		}
	});
	server.listen(8080, "0.0.0.0");
}
