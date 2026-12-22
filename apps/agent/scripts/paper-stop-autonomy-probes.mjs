import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STOP_DAY } from "@dodash/models";
import { autonomySource } from "./paper-stop-autonomy-source.mjs";
import {
	createAutonomyJournal,
	openAutonomyJournal,
} from "./paper-stop-autonomy-storage.mjs";
import { simulateAutonomy } from "./paper-stop-autonomy-transport.mjs";

// Standalone offline integration: every child reconstructs the plan from the
// original day and opens the transport journal through the public local CLI.
const cli = fileURLToPath(
	new URL("./paper-stop-autonomy.mjs", import.meta.url),
);
const [day] = process.argv.slice(2);
if (process.argv.length !== 3 || !day || day.startsWith("-"))
	throw Error("INVALID_COMMAND");
const source = await autonomySource(day);
const { plan, head } = source;
const dir = mkdtempSync(join(tmpdir(), "autonomy-probes-"));
function child(command, file, exit, ...args) {
	const r = spawnSync(
		process.execPath,
		[cli, command, day, file, ...args.map(String)],
		{ encoding: "utf8" },
	);
	assert.equal(r.status, exit, r.stderr);
	return JSON.parse(r.stdout);
}
function start(file) {
	const j = createAutonomyJournal(file, plan, head);
	j.append({ type: "SIMULATE", now: STOP_DAY.firstDueAt - 1 });
	return j;
}
function probe(name) {
	let watch;
	const file = join(dir, `${name}.sqlite`);
	const sender = start(file);
	const index = plan.findIndex((a) => a.kind === "L2");
	const { sendAt } = plan[index];
	try {
		simulateAutonomy(sender, source, index);
		sender.append({ type: "RESERVE", index, now: sendAt });
		if (name === "STOPPED") {
			const bytes = readFileSync(file);
			const stalled = child("inspect", file, 2, plan[index].slotAt + 2001);
			assert.equal(stalled.watch, "STALE");
			watch = stalled.watch;
			assert(readFileSync(file).equals(bytes));
			assert.equal(child("stop", file, 0).code, name);
			assert.throws(
				() =>
					sender.append({
						type: "RESULT",
						outcome: "OK",
						index,
						now: sendAt + 10,
					}),
				/CONFLICT/,
			);
		} else if (name === "RATE_LIMIT")
			sender.append({ type: "RATE_LIMIT", index, now: sendAt + 10 });
		else if (name === "TIMEOUT")
			sender.append({
				type: "RESULT",
				index,
				now: plan[index].slotAt + 2001,
				outcome: "OK",
			});
	} finally {
		sender.close();
	}
	const check = openAutonomyJournal(file, plan, head, name !== "LOST");
	try {
		const { state } = check.snapshot();
		assert.equal(state.code, name === "TIMEOUT" ? "MISSING" : name);
		assert.equal(state.totals.reads, 1);
		return {
			watch,
			code: state.code,
			charged: state.totals.reads,
			unresolved: state.inFlight.length,
			missing: state.totals.missing,
		};
	} finally {
		check.close();
	}
}
try {
	const file = join(dir, "clean.sqlite");
	const j = start(file);
	try {
		simulateAutonomy(j, source, 8);
	} finally {
		j.close();
	}
	const completed = child("resume", file, 0);
	const final = child("inspect", file, 0, completed.finishedAt);
	assert.equal(final.watch, "COMPLETE");
	assert.equal(final.tip, completed.tip);
	const { watch, ...stopped } = probe("STOPPED");
	console.log(
		JSON.stringify(
			{
				completed,
				watch: [watch, final.watch],
				stopped,
				lost: probe("LOST"),
				rateLimit: probe("RATE_LIMIT"),
				timeout: probe("TIMEOUT"),
			},
			null,
			2,
		),
	);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
