import { fork } from "node:child_process";
import { isDeepStrictEqual as same } from "node:util";
import { createPaperStopReplayCheckpoint } from "@dodash/models";
import {
	genesis,
	makeFrame,
} from "../test/stop-container/clock-cloud-wire.mjs";
import {
	checkpointBinding,
	checkpointTip,
	makeRemoteCheckpoint,
} from "../test/stop-container/clock-remote-witness.mjs";
import { marketWindowPrefix } from "./paper-stop-market-replay-engine.mjs";

const worker = new URL(
	"./paper-stop-market-clock-checkpoint-child.mjs",
	import.meta.url,
);
const sessionFor = (mode) =>
	mode === "WALL" ? "P2.1x-v1" : "P2.1x-injected-v1";
function check(ok, code = "MISMATCH") {
	if (!ok) throw Error(code);
}

// Capture validated ACKs at their point of receipt. Never infer one from a
// successful local append, and never let a missing one release the next frame.
export function checkpointSupervisor({
	dir,
	identity,
	mode,
	signal,
	mirror,
	now,
	progress,
}) {
	const session = sessionFor(mode),
		{ bootId, at } = identity,
		deadline = at + 810000;
	check(
		typeof mirror === "function" &&
			Number.isSafeInteger(at) &&
			(mode === "WALL"
				? identity.object === "P2.1y2-v1"
				: mode === "INJECTED" && identity.object === "P2.1y2-injected-v1"),
		"INVALID_CONFIG",
	);
	const binding = checkpointBinding(identity, session);
	const actor = createPaperStopReplayCheckpoint().start(),
		state = () => actor.getSnapshot().context.control;
	const frames = [],
		times = {},
		life = new AbortController(),
		closed = Promise.withResolvers();
	let child,
		timer,
		veto,
		finished = false,
		last = at,
		caught = false;
	function guard() {
		if (veto) throw Error(veto);
		const t = now();
		check(Number.isSafeInteger(t) && t >= last, "INVALID_JOURNAL");
		check(t < deadline, "EXPIRED");
		last = t;
		return t;
	}
	function stop(code) {
		if (veto || finished) return;
		veto = code;
		actor.send(
			code === "STOP"
				? { type: "STOP", now: now() }
				: { type: "VETO", code, now: now() },
		);
		life.abort();
		if (child && child.exitCode === null && child.signalCode === null)
			child.kill("SIGKILL");
	}
	const cancel = () => stop("STOP");
	signal.addEventListener("abort", cancel, { once: true });
	if (signal.aborted) cancel();
	function advance(type, fields = {}) {
		const t = guard();
		actor.send({ type, binding, now: t, ...fields });
		const s = state();
		check(!["failed", "halted"].includes(s.status), s.code);
		return t;
	}
	function post(message) {
		child.send(message, (error) => {
			if (error) stop("UNCERTAIN");
		});
	}
	function reply(message) {
		if (veto || finished) return;
		try {
			const s = state();
			if (s.code === "OPEN") {
				check(
					same(message, {
						type: "CHECKPOINT",
						hash: frames[1].data.event.hash,
					}),
				);
				const tip = checkpointTip(frames[1], times.startAckAt);
				times.checkpointAt = advance("CHECKPOINT", {
					tip,
					complete: false,
					from: 0,
					parent: genesis,
				});
				progress("CHECKPOINT", times.checkpointAt);
			} else {
				check(
					s.code === "FROZEN" &&
						same(message, { type: "CAUGHT_UP", hash: s.frozen.bookHash }),
				);
				const tip = checkpointTip(frames[247], times.publishAckAt);
				times.checkedAt = advance("CAUGHT_UP", {
					tip,
					complete: true,
					from: s.checkpoint.seq,
					parent: s.checkpoint.head,
				});
				check(state().status === "checked");
				caught = true;
				progress("CAUGHT_UP", times.checkedAt);
			}
		} catch (error) {
			stop(error.message === "EXPIRED" ? "EXPIRED" : "MISMATCH");
		}
	}
	function open(start) {
		times.openedAt = advance("OPEN", { deadline });
		progress("OPEN", times.openedAt);
		timer = setTimeout(() => stop("EXPIRED"), deadline - times.openedAt);
		child = fork(worker, [dir, mode], {
			env: {},
			execArgv: [
				"--no-experimental-fetch",
				"--permission",
				"--allow-fs-read=*",
				"--allow-worker",
			],
			stdio: ["ignore", "ignore", "ignore", "ipc"],
			serialization: "advanced",
		});
		child.on("message", reply);
		child.on("error", () => stop("UNCERTAIN"));
		child.once("close", (code) => {
			if (!caught || code !== 0) stop("UNCERTAIN");
			closed.resolve();
		});
		post({ type: "OPEN", start });
	}
	async function confirm(kind, data) {
		const before = guard(),
			seq = frames.length + 1;
		check(seq <= 249 && kind === (seq === 1 ? "PREFIX" : "RELAY"));
		if (seq === 249)
			check(
				caught &&
					state().status === "checked" &&
					data.event.type === "VERIFIED" &&
					data.event.hash === state().frozen.bookHash,
			);
		const frame = makeFrame(
			session,
			bootId,
			seq,
			frames.at(-1)?.digest ?? genesis,
			kind,
			structuredClone(data),
		);
		const receipt = await mirror(kind, data),
			after = guard();
		const ackAt = receipt?.ackAt;
		check(
			Number.isSafeInteger(ackAt) &&
				ackAt >= before &&
				ackAt <= after &&
				same(receipt, { session, bootId, seq, digest: frame.digest, ackAt }),
			"UNCERTAIN",
		);
		frames.push(frame);
		if (seq === 2) {
			check(
				data.event.type === "START" && data.event.sessionId === `clock-${mode}`,
			);
			times.startAckAt = ackAt;
			open(data.event);
		} else if (seq === 248) {
			check(data.event.type === "PUBLISH" && data.event.book.revision === 14);
			times.publishAckAt = ackAt;
			progress("PUBLISH_ACK", ackAt);
		} else if (seq === 249) {
			times.verifiedAt = ackAt;
			progress("VERIFIED_ACK", ackAt);
		}
	}
	function matches({ events, payloads }) {
		check(
			frames.length === 248 &&
				events.length === 247 &&
				payloads.length === 247 &&
				same(marketWindowPrefix.evidence(dir).files, frames[0].data),
		);
		for (const [index, event] of events.entries())
			check(same(frames[index + 1].data, { event, payload: payloads[index] }));
	}
	async function verify(read) {
		guard();
		check(
			state().code === "CHECKPOINT" &&
				frames.length === 248 &&
				times.checkpointAt <= times.publishAckAt,
			"INCOMPLETE",
		);
		const tip = checkpointTip(frames[247], times.publishAckAt);
		times.freezeAt = advance("FREEZE", { tip });
		progress("FREEZE", times.freezeAt);
		const rows = read();
		matches(rows);
		guard();
		post({ type: "FREEZE", ...rows });
		await closed.promise;
		guard();
		check(caught && state().status === "checked");
		matches(read());
		guard();
		return tip.bookHash;
	}
	function result() {
		guard();
		check(caught && frames.length === 249 && state().status === "checked");
		return makeRemoteCheckpoint(identity, frames, times);
	}
	async function close() {
		clearTimeout(timer);
		signal.removeEventListener("abort", cancel);
		if (!caught) cancel();
		if (child) await closed.promise;
		finished = true;
		actor.stop();
	}
	return { signal: life.signal, confirm, verify, result, close };
}
