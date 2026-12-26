import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import {
	runPaperStopAutonomous as cli,
	reportAutonomous,
} from "./paper-stop-autonomous.mjs";
import { simulationDriver } from "./paper-stop-autonomous-driver.mjs";
import { createReplayVerifier } from "./paper-stop-autonomous-replay.mjs";
import { simulateAutonomous } from "./paper-stop-autonomous-runner.mjs";
import { openSimulation } from "./paper-stop-autonomous-session.mjs";
import {
	openAutonomousStore,
	stopAutonomous,
} from "./paper-stop-autonomous-store.mjs";
import { genesis } from "./paper-stop-autonomous-store-proof.mjs";

function path() {
	const dir = mkdtempSync(join(tmpdir(), "autonomous-local-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	return join(dir, "run.sqlite");
}
function snapshot(file) {
	const r = openAutonomousStore(file, { readOnly: true });
	try {
		return r.doubleSnapshot();
	} finally {
		r.close();
	}
}
it("V1: prepare is a disabled diagnostic, not a launch command", async () => {
	const file = path();
	const expected = await cli(["prepare"]);
	expect(expected).toMatchObject({
		state: "DISABLED",
		arm: "NOT_AUTHORIZED",
		remote: "UNVERIFIED",
		required: [
			"ARTIFACT",
			"NUMERIC_PARITY",
			"WATCH",
			"STOP",
			"BUDGET",
			"APPROVAL",
		],
	});
	const executable = fileURLToPath(
		new URL("./paper-stop-autonomous.mjs", import.meta.url),
	);
	const p = spawnSync(
		process.execPath,
		["--no-warnings", "--no-experimental-fetch", executable, "prepare"],
		{ encoding: "utf8", env: {} },
	);
	expect(p.status).toBe(2);
	expect(JSON.parse(p.stdout)).toEqual(expected);
	for (const a of [
		[],
		["ARM", file],
		["public", file],
		["prepare", file],
		["simulate", file, "--live"],
		["simulate", ""],
		["resume"],
		["simulate-continuous", file, "--repeat"],
	])
		await expect(cli(a)).rejects.toThrow("INVALID_COMMAND");
	expect(existsSync(file)).toBe(false);
}, 20000);
it("V1: rejects foreign files and never overwrites a previous session", async () => {
	const file = path();
	writeFileSync(file, "foreign", { mode: 0o600 });
	for (const op of ["report", "resume", "simulate", "simulate-continuous"])
		await expect(cli([op, file])).rejects.toThrow();
	expect(readFileSync(file, "utf8")).toBe("foreign");
});
it("V3: a pre-cancelled start sends nothing; a cancelled recovery revokes rather than adopting the lease", async () => {
	const file = path(),
		signal = AbortSignal.abort();
	await expect(cli(["simulate", file], signal)).rejects.toThrow("STOP");
	expect(existsSync(file)).toBe(false);
	const s = await openSimulation(file, "DAY");
	await s.close();
	await expect(cli(["resume", file], signal)).rejects.toThrow("STOP");
	const { head, rows } = snapshot(file);
	expect(head.state.code).toBe("STOP");
	expect(rows.map((r) => r.event.type)).toEqual(["SIMULATE", "STOP"]);
}, 20000);
it("V3: recovery refuses a reserved response, records UNCERTAIN once and cannot report COMPLETE", async () => {
	const file = path(),
		s = await openSimulation(file, "DAY");
	try {
		const wake = s.control().closeAt + s.plan.delayMs;
		await s.advance(wake);
		s.reserve(true, wake);
		const before = readFileSync(file);
		const progress = await cli(["snapshot", file]);
		expect(progress).toMatchObject({
			clock: "INJECTED",
			phase: "collecting",
			revision: 0,
			inFlight: 4,
			open: 0,
			lastAt: wake,
			lastRowAcknowledged: true,
		});
		expect(progress).not.toHaveProperty("health");
		expect(readFileSync(file).equals(before)).toBe(true);
	} finally {
		await s.close();
	}
	await expect(cli(["resume", file])).rejects.toThrow("UNCERTAIN");
	const final = snapshot(file);
	expect(final.rows.at(-1).event).toMatchObject({
		type: "RECOVER",
		verified: false,
	});
	expect(final.head.state).toMatchObject({
		status: "halted",
		code: "UNCERTAIN",
		owner: null,
		summary: { candles: 4 },
	});
	await expect(cli(["resume", file])).rejects.toThrow("INVALID_JOURNAL");
	expect(() => reportAutonomous(file)).toThrow("INCOMPLETE");
	expect(snapshot(file)).toEqual(final);
}, 20000);
it("V3: independent STOP interrupts the watch and wins over the previous owner", async () => {
	const file = path(),
		s = await openSimulation(file, "DAY");
	try {
		const stopped = stopAutonomous(file);
		await expect(s.pulse()).rejects.toThrow("STOP");
		expect(s.watchLoss.aborted).toBe(true);
		s.stop("MISMATCH");
		expect(s.store.head()).toEqual(stopped);
	} finally {
		await s.close();
	}
}, 20000);
it("V2/V4: native C1 replays under worker permissions, never seals a publication alone and restores actual send times", async () => {
	const file = path(),
		s = await openSimulation(file, "DAY"),
		driver = simulationDriver(s);
	const v = createReplayVerifier({
		source: { file },
		manifest: s.control().hash,
		generation: 1,
		root: genesis().root,
		deadline: s.control().leaseUntil,
		now: s.now,
	});
	try {
		const head = await driver.cycle();
		const tip = {
			seq: head.seq,
			head: head.root,
			bookHash: head.state.bookHash,
		};
		expect(await v.checkpoint(head.seq)).toMatchObject({
			code: "CHECKPOINT",
			checkpoint: tip,
		});
		expect(await v.freeze(tip)).toMatchObject({ code: "INCOMPLETE" });
		expect(() => reportAutonomous(file)).toThrow("INCOMPLETE");
	} finally {
		driver.close();
		await Promise.all([v.close(), s.close()]);
	}
	const restored = await openSimulation(file, "DAY", true);
	try {
		expect(restored.ctx.history).toHaveLength(4);
		for (const a of restored.ctx.history) expect(a.sentAt).toBe(a.slotAt + 20);
		expect(restored.control()).toMatchObject({
			code: "RECOVERED",
			revision: 1,
			summary: { candles: 4 },
		});
	} finally {
		await restored.close();
	}
	const cancel = new AbortController();
	const resuming = cli(["resume", file], cancel.signal);
	const timer = setTimeout(() => cancel.abort(), 25);
	try {
		await expect(resuming).rejects.toThrow("STOP");
	} finally {
		clearTimeout(timer);
	}
	expect(snapshot(file).head.state).toMatchObject({
		code: "STOP",
		revision: 1,
	});
}, 120000);
it("V3: supervisor cancellation after publication persists STOP before another dispatch", async () => {
	const file = path(),
		ctrl = new AbortController();
	await expect(
		simulateAutonomous(file, {
			signal: ctrl.signal,
			onProgress: () => ctrl.abort(),
		}),
	).rejects.toThrow("STOP");
	expect(snapshot(file).head.state).toMatchObject({
		code: "STOP",
		revision: 1,
		summary: { candles: 4, books: 0 },
	});
}, 60000);
