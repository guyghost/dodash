import { fork } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectPaperStopAutonomous } from "@dodash/models";
import {
	openAutonomousStore,
	stopAutonomous,
} from "./paper-stop-autonomous-store.mjs";

export { stopAutonomous };

// Only a model verdict crosses IPC. No positions, balances or journal contents.
const outcomes = new Set([
	"WAITING",
	"HEALTHY",
	"STALE",
	"UNAVAILABLE",
	"STOPPED",
	"FAILED",
	"COMPLETE",
]);
const alerts = new Set(["STALE", "UNAVAILABLE", "STOPPED", "FAILED"]);
export function inspectAutonomous(file, now = Date.now()) {
	let reader;
	try {
		reader = openAutonomousStore(file, { readOnly: true });
		const { head, confirmed } = reader.projection();
		const result = inspectPaperStopAutonomous(head.state, now);
		if (!confirmed && ["WAITING", "HEALTHY"].includes(result))
			return "UNAVAILABLE";
		return result;
	} catch {
		return "UNAVAILABLE";
	} finally {
		reader?.close();
	}
}
function watchChild(file, intervalMs) {
	if (
		!process.send ||
		!process.permission ||
		process.permission.has("fs.write") ||
		typeof globalThis.fetch !== "undefined"
	)
		throw Error("UNAVAILABLE");
	function pulse(id, now) {
		process.send({ id, now, status: inspectAutonomous(file, now) });
	}
	process.on("disconnect", () => process.exit(0));
	process.on("message", ({ id, now }) => pulse(id, now));
	if (intervalMs) {
		pulse(0, Date.now());
		setInterval(() => pulse(0, Date.now()), intervalMs);
	}
}
/** intervalMs=0 disables the wall timer for manually injected simulation time. */
export function startAutonomousWatch(
	file,
	{ intervalMs = 1000, onHeartbeat = () => {}, onAlert = () => {} } = {},
) {
	if (
		!Number.isSafeInteger(intervalMs) ||
		intervalMs < 0 ||
		intervalMs > 300000
	)
		throw Error("INVALID_CONFIG");
	const child = fork(
		new URL(import.meta.url),
		["child", resolve(file), String(intervalMs)],
		{
			env: {},
			execArgv: [
				"--no-experimental-fetch",
				"--permission",
				"--allow-fs-read=*",
			],
			stdio: ["ignore", "ignore", "ignore", "ipc"],
		},
	);
	let stopped = false,
		serial = 0,
		timeout;
	const pending = new Map();
	const done = new Promise((resolve) => child.once("close", resolve));
	function lost() {
		if (stopped) return;
		void stop();
		onAlert("UNAVAILABLE");
	}
	function stop() {
		if (!stopped) {
			stopped = true;
			clearTimeout(timeout);
			for (const request of pending.values()) {
				clearTimeout(request.timer);
				request.finish("UNAVAILABLE");
			}
			pending.clear();
			child.kill("SIGKILL");
		}
		return done;
	}
	function arm() {
		clearTimeout(timeout);
		if (intervalMs) timeout = setTimeout(lost, Math.max(10000, intervalMs * 2));
	}
	child.once("error", lost);
	child.once("exit", lost);
	child.on("message", ({ id, now, status }) => {
		if (stopped) return;
		const request = pending.get(id);
		if (
			!outcomes.has(status) ||
			(id === 0 ? !intervalMs : !request || now !== request.now)
		)
			return lost();
		arm();
		if (request) {
			pending.delete(id);
			clearTimeout(request.timer);
			request.finish(status);
		}
		onHeartbeat(status, now);
		if (alerts.has(status)) onAlert(status, now);
	});
	arm();
	function pulse(now = Date.now()) {
		if (stopped || !Number.isSafeInteger(now) || now < 0)
			return Promise.resolve("UNAVAILABLE");
		const id = ++serial;
		return new Promise((finish) => {
			pending.set(id, { finish, now, timer: setTimeout(lost, 10000) });
			child.send({ id, now }, (e) => {
				if (e) lost();
			});
		});
	}
	return { pid: child.pid, pulse, stop };
}

if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	const [command, file, interval] = process.argv.slice(2);
	try {
		if (command === "child" && process.send) watchChild(file, Number(interval));
		else {
			if (process.argv.length !== 4 || !["inspect", "stop"].includes(command))
				throw Error("INVALID_CONFIG");
			const stopped = command === "stop" ? stopAutonomous(file) : null;
			const status = inspectAutonomous(file, stopped?.state.lastAt);
			console.log(JSON.stringify({ status }));
			if (
				status === "UNAVAILABLE" ||
				(command === "stop" && status !== "STOPPED")
			)
				process.exitCode = 1;
		}
	} catch {
		console.log(JSON.stringify({ status: "UNAVAILABLE" }));
		process.exitCode = 1;
	}
}
