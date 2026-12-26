import { fork } from "node:child_process";
import { T } from "./paper-stop-market-relay-fixture.mjs";

const failure = Object.freeze({ ok: false });
const offline = new URL(
	"./paper-stop-market-clock-worker.mjs",
	import.meta.url,
);
const now = () => process.hrtime.bigint();
const project = (origin, at) => T + 73205 + Number((at - origin) / 1_000_000n);

// The supervisor owns the absolute publication deadline. This independent fuse
// bounds an unresponsive worker even if no IPC or exit notification arrives.
export function clockCandidateJob(events, connector, originNs) {
	const result = Promise.withResolvers(),
		closed = Promise.withResolvers();
	let child,
		timer,
		launchedAt = null,
		stopping = false,
		delivered = false;
	function stop() {
		if (!stopping) {
			stopping = true;
			clearTimeout(timer);
			result.resolve(failure);
			if (child && child.exitCode === null && child.signalCode === null) {
				try {
					child.kill("SIGKILL");
				} catch {
					/* close still owns the reap signal */
				}
			}
			if (!child) closed.resolve();
		}
	}
	function cancel() {
		stop();
		return closed.promise;
	}
	try {
		const begin = events.at(-1);
		if (
			begin?.type !== "BEGIN" ||
			![T + 360000, T + 660000].includes(begin.now)
		)
			throw Error("INVALID_STEP");
		const revision = begin.now === T + 660000 ? 14 : 13;
		const launched = now();
		if (typeof originNs !== "bigint" || originNs < 0n || originNs > launched)
			throw Error("INVALID_TIME");
		launchedAt = project(originNs, launched);
		child = fork(offline, [], {
			execPath: process.execPath,
			execArgv: ["--no-experimental-fetch"],
			env: {},
			stdio: ["ignore", "ignore", "ignore", "ipc"],
			serialization: "advanced",
		});
		child.once("close", () => {
			clearTimeout(timer);
			stopping = true;
			result.resolve(failure);
			closed.resolve();
		});
		child.on("error", stop);
		child.once("disconnect", () => {
			if (!delivered) stop();
		});
		child.once("message", (message) => {
			const received = now();
			if (stopping) return;
			const { step, worker, started, finished } = message ?? {};
			if (
				step?.book?.revision !== revision ||
				![worker, started, finished].every((t) => typeof t === "bigint") ||
				worker < launched ||
				started < worker ||
				finished < started ||
				finished > received ||
				(revision === 14 && started - worker < 12_000_000_000n)
			) {
				stop();
				return;
			}
			delivered = true;
			result.resolve({
				ok: true,
				step,
				launchedAt,
				workerAt: project(originNs, worker),
				startedAt: project(originNs, started),
				finishedAt: project(originNs, finished),
				deliveredAt: project(originNs, received),
			});
		});
		timer = setTimeout(stop, 50000);
		child.send({ events, connector }, (error) => {
			if (error) stop();
		});
	} catch {
		stop();
	}
	return { launchedAt, done: result.promise, cancel };
}
