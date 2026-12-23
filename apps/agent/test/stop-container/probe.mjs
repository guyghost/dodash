import { createServer } from "node:http";
import { createCollectorEngine } from "../../scripts/paper-stop-collector-engine.mjs";
import { syntheticCollectorResponses } from "../../scripts/paper-stop-collector-fixture.mjs";

const start = Date.UTC(2026, 11, 23, 12, 1);
async function measure() {
	const steps = [];
	const engine = createCollectorEngine();
	try {
		for (const revision of [12, 13]) {
			const inputs = syntheticCollectorResponses(revision, start);
			const t = performance.now();
			const { positions, fingerprint } = await engine.compute(
				revision,
				start,
				inputs,
			);
			steps.push({
				revision,
				positions,
				fingerprint,
				elapsedMs: performance.now() - t,
			});
		}
		return {
			scenario: "P2.1j",
			node: process.version,
			platform: process.platform,
			arch: process.arch,
			steps,
		};
	} finally {
		await engine.close();
	}
}
// Even an abandoned probe must stop without a second request from its controller.
setTimeout(() => process.exit(2), 285000).unref();
if (process.argv[2] === "--once") {
	console.log(JSON.stringify(await measure()));
} else {
	let used = false;
	const server = createServer(async (req, res) => {
		if (req.method === "GET" && req.url === "/health")
			return res.writeHead(200).end("ok");
		if (
			req.method !== "POST" ||
			req.url !== "/probe" ||
			req.headers["transfer-encoding"] ||
			Number(req.headers["content-length"] ?? 0) !== 0
		)
			return res.writeHead(403).end();
		if (used) return res.writeHead(409).end();
		used = true;
		try {
			const proof = await measure();
			res
				.writeHead(200, {
					"content-type": "application/json",
					"cache-control": "no-store",
					connection: "close",
				})
				.end(JSON.stringify(proof));
		} catch {
			res.writeHead(500).end();
		} finally {
			server.close();
		}
	});
	server.listen(8080, "0.0.0.0");
}
