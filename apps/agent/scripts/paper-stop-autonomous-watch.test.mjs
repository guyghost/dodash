import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STOP_DAY, resolvePaperStopAutonomous as step } from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import { openAutonomousStore } from "./paper-stop-autonomous-store.mjs";
import {
	inspectAutonomous,
	startAutonomousWatch,
	stopAutonomous,
} from "./paper-stop-autonomous-watch.mjs";

const owner = "sim-1",
	startAt = STOP_DAY.startAt,
	now = startAt + 359900;
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "autonomous-watch-")),
		file = join(dir, "journal.db");
	const store = openAutonomousStore(file, { create: true, owner });
	const event = {
		type: "SIMULATE",
		run: "SIM-PAPER-C-DAY",
		owner,
		mode: "DAY",
		hash: "a".repeat(64),
		now,
		startAt,
		watchUntil: now + 300000,
		leaseUntil: startAt + 86400000 + 350000,
	};
	store.append(event, step(store.head().state, event));
	store.ack(1, now);
	onTestFinished(() => {
		store.close();
		rmSync(dir, { recursive: true, force: true });
	});
	return { file, store };
}
function watch(file, options = {}) {
	const onHeartbeat = vi.fn(),
		onAlert = vi.fn();
	const child = startAutonomousWatch(file, {
		intervalMs: 0,
		onHeartbeat,
		onAlert,
		...options,
	});
	onTestFinished(async () => {
		await child.stop();
	});
	return { ...child, onHeartbeat, onAlert };
}
it("observes independent time, clock regression and overdue slots without changing a byte", async () => {
	const { file } = fixture();
	const before = readFileSync(file);
	const child = watch(file);
	expect(child.pid).not.toBe(process.pid);
	for (const [stamp, expected] of [
		[now - 1, "UNAVAILABLE"],
		[now, "WAITING"],
		[now + 100, "HEALTHY"],
		[now + 600, "HEALTHY"],
		[now + 601, "STALE"],
	])
		expect(await child.pulse(stamp)).toBe(expected);
	expect(child.onHeartbeat).toHaveBeenCalledTimes(5);
	expect(child.onAlert.mock.calls.map(([status]) => status)).toEqual([
		"UNAVAILABLE",
		"STALE",
	]);
	expect(readFileSync(file).equals(before)).toBe(true);
}, 20000);
it("never creates missing evidence and reports heartbeat loss on unexpected child death", async () => {
	const { file } = fixture();
	const missing = `${file}.missing`;
	const child = watch(missing, { intervalMs: 25 });
	await vi.waitFor(
		() =>
			expect(child.onHeartbeat).toHaveBeenCalledWith(
				"UNAVAILABLE",
				expect.any(Number),
			),
		{ timeout: 10000 },
	);
	expect(existsSync(missing)).toBe(false);
	expect(inspectAutonomous(missing, now)).toBe("UNAVAILABLE");
	const other = watch(file);
	expect(await other.pulse(now)).toBe("WAITING");
	process.kill(other.pid, "SIGKILL");
	await vi.waitFor(
		() => expect(other.onAlert).toHaveBeenCalledWith("UNAVAILABLE"),
		{ timeout: 5000 },
	);
	expect(await other.pulse(now)).toBe("UNAVAILABLE");
}, 25000);
it("private STOP process wins against outstanding effects; no late confirmation, restart or second STOP", async () => {
	const { file, store } = fixture();
	const child = watch(file);
	const reserve = { type: "RESERVE", owner, revision: 1, now: now + 100 };
	const admitted = store.append(reserve, step(store.head().state, reserve));
	expect(await child.pulse(now + 100)).toBe("UNAVAILABLE");
	const command = fileURLToPath(
		new URL("./paper-stop-autonomous-watch.mjs", import.meta.url),
	);
	const out = execFileSync(
		process.execPath,
		["--no-experimental-fetch", command, "stop", file],
		{ env: {}, encoding: "utf8" },
	);
	expect(JSON.parse(out)).toEqual({ status: "STOPPED" });
	expect(await child.pulse(now + 100)).toBe("STOPPED");
	expect(() => store.ack(admitted.seq, now + 100)).toThrow("STOP");
	expect(() => store.guard()).toThrow("STOP");
	const stopped = store.head();
	expect(stopped.state.summary.candles).toBe(4);
	expect(stopped.owner).toBe("");
	expect(stopAutonomous(file, now + 101)).toEqual(stopped);
	expect(store.append({ type: "STOP", now: now + 101 }, stopped.state)).toEqual(
		stopped,
	);
	expect(store.doubleSnapshot().rows).toHaveLength(3);
}, 20000);
