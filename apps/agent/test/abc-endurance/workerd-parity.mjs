// Local-only check of the exact prebuilt bundle against the frozen oracle.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { name, verify } from "./drive-endurance.mjs";

const require = createRequire(import.meta.url);
const { Miniflare } = require(
	require.resolve("miniflare", { paths: [require.resolve("wrangler")] }),
);
const dir = new URL(
	"./.cloudflare/output/v1/workers/default/",
	import.meta.url,
);
const config = JSON.parse(
	readFileSync(new URL("worker.config.json", dir), "utf8"),
);
assert.equal(config.name, name);
assert.deepEqual(Object.keys(config.env).sort(), ["LAB", "VERSION"]);
assert.equal(config.manifest.type, "complete");
delete config.manifest.type;
for (const [key, module] of Object.entries(config.manifest.modules)) {
	assert(["worker.js", "worker.js.map"].includes(key));
	module.contents = readFileSync(new URL(`bundle/${key}`, dir), "utf8");
}
const token = randomBytes(32).toString("hex");
config.env.LAB_ACCESS = {
	type: "text",
	value: `${Date.now() + 2700000}:${token}`,
};
const mf = new Miniflare({ workers: [{ config }] });
try {
	const post = (authorized, body) =>
		mf.dispatchFetch("http://localhost/verify", {
			method: "POST",
			body,
			headers: authorized ? { authorization: `Bearer ${token}` } : {},
		});
	assert.equal((await post(false)).status, 403);
	assert.equal((await post(true, "x")).status, 403);
	let version,
		written = 0,
		operations = 0;
	for (let i = 1; i <= 147; i++) {
		const response = await post(true);
		assert.equal(
			response.status,
			200,
			`workerd attempt ${i}: HTTP ${response.status}`,
		);
		const r = await response.json();
		version ??= r.version;
		assert(version);
		verify(r, version, i, written);
		written = r.totalRowsWritten;
		operations += r.operations;
		if (i === 73) await sleep(91000);
	}
	assert.equal(operations, 152);
	console.log("workerd: 144 exact proofs and durable STOP verified");
} finally {
	await mf.dispose();
}
