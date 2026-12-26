import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify, isDeepStrictEqual as same } from "node:util";
import { relayScenarios, T } from "./paper-stop-market-relay-fixture.mjs";
import { openMarketRelay } from "./paper-stop-market-relay-store.mjs";
import { computeMarketWindow } from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

function check(ok) {
	if (!ok) throw Error("MISMATCH");
}
async function segment(dir, name, phase) {
	const { stdout } = await promisify(execFile)(
		process.execPath,
		[
			"--no-experimental-fetch",
			join(import.meta.dirname, "paper-stop-market-relay-child.mjs"),
			dir,
			name,
			phase,
		],
		{ timeout: 540000, env: {}, maxBuffer: 65536 },
	);
	return JSON.parse(stdout);
}
function reopen(dir, name, run) {
	const db = openMarketRelay(join(dir, `${name}-${run}.sqlite`), {
		readOnly: true,
	});
	try {
		return [db.events(), db.payloads(), db.read()];
	} finally {
		db.close();
	}
}
async function trial(dir, name) {
	const direct = await segment(dir, name, "direct");
	const cut = await segment(dir, name, "cut");
	const restart = cut.cut ? await segment(dir, name, "resume") : cut;
	check(!direct.cut && !restart.cut && same(direct.report, restart.report));
	check(same(reopen(dir, name, "direct"), reopen(dir, name, "restart")));
	const { code, verified, steps, begins } = direct.report;
	const veto = { gap: "INCOMPLETE", thin: "INSUFFICIENT_DEPTH" }[name];
	check(
		veto
			? code === veto && !verified && !steps.length
			: code === "MATCH" &&
					steps.length === 2 &&
					verified === steps[1].hash &&
					begins === 2,
	);
	check(
		cut.cut ===
			(veto
				? null
				: ["before", "waiting"].includes(name)
					? "SOLD"
					: "PUBLISHED"),
	);
	return {
		restartAfter: cut.cut,
		...direct.report,
		wall: {
			direct: direct.timings,
			restart: cut.cut ? [...cut.timings, ...restart.timings] : cut.timings,
		},
	};
}
try {
	const [dir, ...names] = process.argv.slice(2);
	check(
		dir &&
			typeof globalThis.fetch === "undefined" &&
			new Set(names).size === names.length &&
			names.every((name) => Object.hasOwn(relayScenarios, name)),
	);
	mkdirSync(dir, { mode: 0o700 });
	const { sourceHash, bookHash, traceHash, checkpointHash } =
		await computeMarketWindow(T + 60000, windowCandles(T + 60000, 12), dir);
	const scenarios = {};
	for (const name of names.length ? names : Object.keys(relayScenarios)) {
		scenarios[name] = await trial(dir, name);
	}
	console.log(
		JSON.stringify(
			{
				protocol: "P2.1v",
				node: process.versions.node,
				sourceHash,
				bookHash,
				traceHash,
				checkpointHash,
				scenarios,
			},
			null,
			2,
		),
	);
} catch {
	console.error("RELAY_CHECK_FAILED");
	process.exitCode = 1;
}
