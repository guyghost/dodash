import {
	closeSync,
	fsyncSync,
	openSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { STOP_DAY } from "@dodash/models";
import { simulationDriver } from "./paper-stop-autonomous-driver.mjs";
import { dayMs, digest, requireProof } from "./paper-stop-autonomous-proof.mjs";
import { createReplayVerifier } from "./paper-stop-autonomous-replay.mjs";
import { openSimulation } from "./paper-stop-autonomous-session.mjs";
import { genesis } from "./paper-stop-autonomous-store-proof.mjs";

function verifier(s, deadline, onVeto) {
	return createReplayVerifier({
		source: { file: s.file },
		manifest: s.control().hash,
		generation: 1,
		root: genesis().root,
		deadline,
		now: s.now,
		onVeto,
	});
}
function proof(head) {
	return { seq: head.seq, head: head.root, bookHash: head.state.bookHash };
}
function checked(result, head, final) {
	requireProof(result.code === (final ? "CHECKED" : "CHECKPOINT"), result.code);
	requireProof(
		same(result.checkpoint, { ...proof(head), ackAt: head.state.lastAt }),
	);
	return result.checkpoint;
}
// Even a complete early replay does not replace a second cold calculation.
async function cold(s, head, final) {
	s.cancellation.throwIfAborted();
	const fresh = verifier(s, head.state.leaseUntil);
	s.cancellation.addEventListener("abort", fresh.stop, { once: true });
	try {
		const result = await (final
			? fresh.freeze(proof(head))
			: fresh.checkpoint(head.seq));
		return checked(result, head, final);
	} finally {
		s.cancellation.removeEventListener("abort", fresh.stop);
		await fresh.close();
	}
}
function readStable(s, head) {
	const snapshot = s.store.doubleSnapshot();
	requireProof(
		same(snapshot.head, head) && snapshot.acks.length === head.seq,
		"UNCERTAIN",
	);
	return snapshot;
}
async function rotate(s, early, head) {
	const { segment, bookHash, leaseUntil, summary } = head.state;
	// Only the offline, two-segment fixture has a second budget. The next
	// segment carries the complete prior book, not another initial endowment.
	requireProof(
		head.state.simulated &&
			head.state.mode === "CONTINUOUS" &&
			segment === 1 &&
			summary.publications === STOP_DAY.count,
		"BUDGET",
	);
	const first = checked(await early.checkpoint(head.seq), head, false);
	requireProof(same(first, await cold(s, head, false)));
	const snapshot = readStable(s, head);
	const archive = `${s.file}.segment-${segment}.json`;
	const fd = openSync(archive, "wx", 0o600);
	try {
		writeFileSync(fd, JSON.stringify(snapshot));
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	const archiveHash = digest(snapshot);
	requireProof(
		digest(JSON.parse(readFileSync(archive, "utf8"))) === archiveHash,
	);
	await s.pulse();
	s.cancellation.throwIfAborted();
	s.send(
		{
			type: "RENEW",
			leaseUntil: leaseUntil + dayMs,
			hash: bookHash,
			reconciled: true,
			budget: true,
		},
		{ seq: head.seq, root: head.root, bookHash, archiveHash },
	);
}
async function reconcile(s, early) {
	await s.ctx.engine.close();
	await s.pulse();
	s.cancellation.throwIfAborted();
	const accounts = s.ctx.accounts.summary(s.ctx.book);
	const head = s.send({ type: "FINISH" }, { accounts });
	const first = checked(await early.freeze(proof(head)), head, true);
	await early.close();
	const second = await cold(s, head, true);
	requireProof(same(first, second));
	const { ackRoot } = readStable(s, head);
	await s.pulse();
	s.cancellation.throwIfAborted();
	return s.send(
		{ type: "RECONCILED", verified: true, hash: first.bookHash },
		{ early: first, cold: second, ackRoot, closed: true },
	);
}
export async function simulateAutonomous(
	path,
	{ mode = "DAY", resume = false, signal, onProgress } = {},
) {
	const cancelWork = new AbortController();
	const s = await openSimulation(resolve(path), mode, resume, signal);
	s.cancellation = cancelWork.signal;
	let driver, early, reason, timer;
	function cancel(code) {
		if (reason) return;
		reason = code;
		cancelWork.abort(Error(code));
		driver?.close();
		early?.stop();
		void s.ctx.engine.close();
	}
	const abort = () => cancel("STOP");
	const lost = () => cancel(s.watchLoss.reason.message);
	try {
		s.watchLoss.addEventListener("abort", lost, { once: true });
		s.watchLoss.throwIfAborted();
		signal?.addEventListener("abort", abort, { once: true });
		if (signal?.aborted) throw Error("STOP");
		driver = simulationDriver(s);
		const segments = mode === "DAY" ? 1 : 2;
		early = verifier(s, s.plan.startAt + segments * dayMs + 350000, cancel);
		// Detect an independent durable STOP even during a long calculation. This
		// timer cannot advance simulated time or reserve another observation.
		timer = setInterval(() => {
			try {
				s.store.guard();
			} catch (error) {
				cancel(error.message);
			}
		}, 500);
		if (
			s.control().mode === "CONTINUOUS" &&
			s.control().revision === STOP_DAY.count &&
			s.control().segment === 1
		)
			await rotate(s, early, s.store.guard());
		while (s.control().revision < segments * STOP_DAY.count) {
			if (reason) throw Error(reason);
			const head = await driver.cycle();
			const { revision } = head.state;
			onProgress?.(revision);
			if (reason) throw Error(reason);
			if (revision === STOP_DAY.count && segments > 1)
				await rotate(s, early, head);
			else if (
				revision === 12 ||
				(revision % 72 === 0 && revision < segments * STOP_DAY.count)
			)
				void early.checkpoint(head.seq);
		}
		driver.close();
		const terminal = await reconcile(s, early);
		requireProof(
			terminal.state.code === "COMPLETE" && same(terminal, s.store.head()),
			"UNCERTAIN",
		);
		return terminal;
	} catch (error) {
		const code = reason ?? error.message;
		s.stop(code);
		throw Error(code, { cause: error });
	} finally {
		clearInterval(timer);
		s.watchLoss.removeEventListener("abort", lost);
		signal?.removeEventListener("abort", abort);
		driver?.close();
		await Promise.all([early?.close(), s.close()]);
	}
}
