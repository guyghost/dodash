import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { openStopRollover } from "./rollover-store.mjs";
import { runRolloverVariants } from "./rollover-variants.mjs";

async function sha(file) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest("hex");
}
const [source, out] = process.argv.slice(2);
assert.equal(
	process.argv.length,
	4,
	"expected settlement.sqlite and new directory",
);
const before = await sha(source);
mkdirSync(out, { mode: 0o700 });
async function run(name, ends) {
	const file = join(out, `${name}.sqlite`);
	let expected = null;
	const results = {},
		heads = [];
	for (const end of ends) {
		const { stdout } = await promisify(execFile)(process.execPath, [
			join(import.meta.dirname, "rollover-child.mjs"),
			source,
			file,
			String(end),
			JSON.stringify(expected),
		]);
		const stage = JSON.parse(stdout);
		Object.assign(results, stage);
		expected = stage.both;
		heads.push(expected.hash);
		console.error(name, end, expected.status);
	}
	const store = openStopRollover(file);
	const checkpoints = [];
	try {
		for (const [id, state] of Object.entries(results)) {
			const rows = store.readAll(id);
			assert.equal(rows.length, state.revision - 16);
			if (rows.length) assert.equal(rows.at(-1).hash, state.hash);
			if (id === "both")
				for (const { revision, hash, snapshot } of rows) {
					if (![17, 155, 156, 157, 443, 444, 445].includes(revision)) continue;
					const { book } = JSON.parse(snapshot);
					checkpoints.push({
						revision,
						hash,
						closeAt: book.closeAt,
						equity: Object.values(book.equity).reduce((a, b) => a + b, 0),
						dailyPnl: Object.values(book.pockets).reduce(
							(a, p) => a + p.lastDailyPnl,
							0,
						),
					});
				}
		}
	} finally {
		store.close();
	}
	assert.deepEqual(
		heads,
		checkpoints.filter((c) => ends.includes(c.revision)).map((c) => c.hash),
	);
	const branches = Object.fromEntries(
		Object.entries(results).map(([id, { revision, status, code, hash }]) => [
			id,
			{ revision, status, code, hash },
		]),
	);
	return { branches, checkpoints, sqliteSha256: await sha(file) };
}
const stops = [155, 156, 443, 444, 445];
const runs = await Promise.allSettled([
	run("direct", [445]),
	run("restart", stops),
]);
for (const r of runs) if (r.status === "rejected") throw r.reason;
const [direct, restart] = runs.map((r) => r.value);
assert.deepEqual(direct, restart);
const variants = runRolloverVariants(out);
assert.equal(await sha(source), before);
console.log(
	JSON.stringify(
		{
			protocol: "P2.1r",
			node: process.versions.node,
			sourceSha256: before,
			restartsAfter: stops.slice(0, -1),
			...direct,
			variants,
		},
		null,
		2,
	),
);
