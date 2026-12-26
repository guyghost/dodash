import { fork } from "node:child_process";
import { createPaperStopReplayCheckpoint } from "@dodash/models";

const audit = new URL("./paper-stop-autonomous-audit.mjs", import.meta.url);
const injected = new URL(
	"./paper-stop-autonomous-replay-injected.mjs",
	import.meta.url,
);
// Only checkpoint identifiers cross IPC. No SQL handle, producer state or
// economic payload is inherited by the verifier. Calls may be queued without
// awaiting economic work on the market path. STOP bypasses that queue.
export function createReplayVerifier({
	module = audit,
	source,
	manifest,
	generation,
	root,
	deadline,
	now,
	onVeto,
}) {
	const binding = { manifest, generation, root };
	const actor = createPaperStopReplayCheckpoint().start();
	const control = () => actor.getSnapshot().context.control;
	const snapshot = () => structuredClone(control());
	let child,
		pending,
		timer,
		closed = false,
		killed = false;
	const stopped = () =>
		["failed", "halted", "checked"].includes(control().status);
	function terminate() {
		clearTimeout(timer);
		// The native Tau subprocess shares only this detached verifier's group.
		if (child?.pid && !killed) {
			killed = true;
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {
				if (child.exitCode === null && child.signalCode === null)
					child.kill("SIGKILL");
			}
		}
		pending?.resolve(snapshot());
		pending = null;
	}
	function send(event) {
		if (stopped()) return;
		actor.send({ ...event, now: now() });
		if (stopped()) {
			terminate();
			if (control().status !== "checked") onVeto?.(control().code);
		}
	}
	function veto(code) {
		send({ type: "VETO", code });
	}
	function stop() {
		send({ type: "STOP" });
		return snapshot();
	}
	function arm() {
		if (stopped()) return;
		const delay = deadline - now();
		if (delay <= 0) return veto("EXPIRED");
		timer = setTimeout(arm, Math.min(delay, 2147483647));
		timer.unref();
	}
	function answer(message) {
		if (stopped()) return;
		if (!pending || message?.id !== pending.id) return veto("INVALID_JOURNAL");
		if (message.error) return veto(message.error);
		const job = pending;
		if (message.tip?.seq !== job.seq) return veto("INCOMPLETE");
		send({
			type: job.freeze ? "CAUGHT_UP" : "CHECKPOINT",
			binding,
			tip: message.tip,
			complete: message.complete,
			from: message.from,
			parent: message.parent,
		});
		pending = null;
		job.resolve(snapshot());
	}
	send({ type: "OPEN", binding, deadline });
	if (!stopped()) {
		if (
			![audit.href, injected.href].includes(module?.href) ||
			typeof source?.file !== "string"
		)
			veto("INVALID_JOURNAL");
		else
			try {
				child = fork(
					new URL("./paper-stop-autonomous-replay-child.mjs", import.meta.url),
					[],
					{
						detached: true,
						env: {},
						execArgv: [
							"--no-experimental-fetch",
							"--permission",
							"--allow-fs-read=*",
							// The fixed native child inherits these permissions and uses
							// four isolated Tau workers. Neither process can write files.
							"--allow-worker",
							...(module.href === injected.href
								? []
								: ["--allow-child-process"]),
						],
						stdio: ["ignore", "ignore", "ignore", "ipc"],
					},
				);
				child.on("message", answer);
				child.on("error", () => veto("UNCERTAIN"));
				child.once("exit", () => veto("UNCERTAIN"));
				child.send({
					binding,
					file: source.file,
					injected: module.href === injected.href,
				});
				arm();
			} catch {
				veto("UNCERTAIN");
			}
	}
	let queue = Promise.resolve(),
		id = 0;
	function schedule(seq, target) {
		// A queued request cannot retroactively borrow a later confirmation.
		const asOf = now();
		queue = queue
			.then(() => {
				if (stopped()) return snapshot();
				if (!Number.isSafeInteger(seq) || seq < 1) return stopInvalid();
				if (target) send({ type: "FREEZE", binding, tip: target });
				if (!target && seq <= (control().checkpoint?.seq ?? 0))
					return stopInvalid();
				if (stopped()) return snapshot();
				if (now() >= deadline) {
					veto("EXPIRED");
					return snapshot();
				}
				const job = Promise.withResolvers();
				pending = { id: ++id, seq, freeze: !!target, resolve: job.resolve };
				child.send({ id, seq, freeze: !!target, asOf });
				return job.promise;
			})
			.catch(() => {
				veto("UNCERTAIN");
				return snapshot();
			});
		return queue;
	}
	function stopInvalid() {
		veto("INVALID_JOURNAL");
		return snapshot();
	}
	async function close() {
		if (closed) return;
		closed = true;
		const done =
			child && child.exitCode === null && child.signalCode === null
				? new Promise((resolve) => child.once("close", resolve))
				: null;
		if (!stopped()) stop();
		terminate();
		await done;
		actor.stop();
	}
	return {
		checkpoint: (seq) => schedule(seq, null),
		freeze: (tip) => schedule(tip?.seq, structuredClone(tip)),
		snapshot,
		stop,
		close,
	};
}
