// Offline DAY: two serialized native readers. No access to verifier registration,
// producer state, signing, transport or write ports.
import { isDeepStrictEqual as same } from "node:util";
import {
	createPaperStopReplayCheckpoint,
	resolveSignedReplayCut,
	STOP_DAY,
} from "@dodash/models";
import {
	check,
	confirm,
	initialTip,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { boundedRelease, withinRelease } from "./control-limit.mjs";

// The full scan has re-derived every row, debit and ACK. Independently link
// that snapshot to the native prefix, including the seal at its exact cut.
export function matchSignedPrefix(copy, prefix) {
	const n = prefix.head.seq;
	check(n > 0 && n < copy.head.seq && copy.acks.length === copy.rows.length);
	let tip = initialTip();
	for (let i = 0; i < n; i++) {
		const { seq, root, state } = copy.rows[i];
		tip = confirm(
			{ ...tip, head: { seq, root, state, owner: state.owner } },
			copy.acks[i],
		);
	}
	check(same(tip, prefix), "MISMATCH");
}

export function signedReplayQueue(options) {
	const { binding } = options;
	return replayQueue(
		options,
		resolveSignedReplayCut,
		binding.event.manifest.hash,
		binding.release.generation,
		false,
	);
}
// EARLY uses the same checkpoint protocol but a separately validated boundary
// selector. Its two final scans retain only a sealed tip, never the whole day.
export function streamingReplayQueue(options, selector) {
	return replayQueue(
		options,
		selector,
		options.journal.guard().state.hash,
		1,
		true,
	);
}
function replayQueue(
	{ journal, reader, verifyFinal, now, onFailure },
	select,
	manifest,
	generation,
	streaming,
) {
	const first = journal.guard();

	const identity = {
		manifest,
		generation,
		root: initialTip().head.root,
	};
	const life = new AbortController();
	let previous = first.state.code === "RECOVERED" ? first : null;
	check(
		previous
			? select(null, previous) === "HOLD"
			: first.seq === 1 &&
					(first.state.code === "ARMED" ||
						(streaming &&
							first.state.code === "SIMULATED" &&
							first.state.mode === "EARLY")),
	);
	const actor = createPaperStopReplayCheckpoint().start();
	const control = () => actor.getSnapshot().context.control;
	function send(event, expected) {
		life.signal.throwIfAborted();
		actor.send({ ...event, binding: identity, now: now() });
		check(control().status === expected, control().code);
	}
	send({ type: "OPEN", deadline: first.state.leaseUntil }, "following");
	const early = reader(fail),
		delayed = reader(fail);
	let closing,
		frozen,
		claimed = false,
		prefixRevisions = 0;
	function close() {
		if (!closing) {
			actor.send({ type: "STOP", now: now() });
			actor.stop();
			life.abort();
			closing = Promise.all([early.close(), delayed.close()]);
		}
		return closing;
	}
	function fail(error) {
		if (life.signal.aborted) return;
		const code = [
			"INVALID_JOURNAL",
			"INCOMPLETE",
			"MISMATCH",
			"EXPIRED",
		].includes(error?.message)
			? error.message
			: "UNCERTAIN";
		actor.send({ type: "VETO", code, now: now() });
		void close().catch(() => {});
		onFailure(code);
	}
	function lane(native) {
		let pending = Promise.resolve();
		function submit(target) {
			const prior = pending;
			// Queue time counts. Never start a new timer when an old job finishes.
			pending = boundedRelease(
				120000,
				async (signal) => {
					await prior;
					const { seq: from, root: parent } = native.tip.head;
					check(target.seq > from);
					while (native.tip.head.seq < target.seq) {
						check(withinRelease(signal), "EXPIRED");
						await native.accept(
							journal.confirmedRow(native.tip.head.seq + 1),
							true,
						);
					}
					check(withinRelease(signal), "EXPIRED");
					const tip = native.receipt(target);
					if (native === delayed)
						send(
							{ type: "CHECKPOINT", from, parent, tip, complete: false },
							"following",
						);
					return tip;
				},
				life.signal,
			);
			pending.catch(fail);
			return pending;
		}
		return { submit, flush: () => pending };
	}
	const fast = lane(early),
		slow = lane(delayed);
	const flush = () => Promise.all([fast.flush(), slow.flush()]);
	async function checkpoint(head) {
		try {
			life.signal.throwIfAborted();
			const target = structuredClone(head);
			check(
				!frozen &&
					target.state.hash === identity.manifest &&
					same(target, journal.guard()),
			);
			const cut = select(previous, target);
			check(cut !== "INVALID_JOURNAL");
			// submit installs the failure handler; only flush joins the slow lane.
			if (cut === "PREFIX") void slow.submit(previous);
			previous = target;
			const next = fast.submit(target);
			if (cut !== "FREEZE") return await next;
			frozen = target;
			const [receipt, prefix] = await flush();
			prefixRevisions = delayed.publications;
			check(
				prefixRevisions === STOP_DAY.count - 1 &&
					same(prefix, control().checkpoint) &&
					same(prefix, delayed.receipt(delayed.tip.head)),
				"INCOMPLETE",
			);
			check(same(target, journal.guard()), "CONFLICT");
			send({ type: "FREEZE", tip: receipt }, "draining");
			return receipt;
		} catch (error) {
			fail(error);
			throw error;
		}
	}
	async function cold(signal) {
		function live() {
			life.signal.throwIfAborted();
			check(withinRelease(signal), "EXPIRED");
		}
		try {
			check(
				!claimed && frozen && control().status === "draining",
				"INCOMPLETE",
			);
			claimed = true;
			live();
			return await verifyFinal(async (copy) => {
				live();
				check(
					same(copy.head, frozen) &&
						(streaming ? copy.lastType : copy.rows.at(-1).event.type) ===
							"FINISH",
				);
				if (streaming) {
					const { row, seal } = journal.confirmedRow(delayed.tip.head.seq);
					check(
						same(delayed.tip.head, {
							seq: row.seq,
							root: row.root,
							state: row.state,
							owner: row.state.owner,
						}) && delayed.tip.ackRoot === seal,
						"MISMATCH",
					);
				} else matchSignedPrefix(copy, delayed.tip);
				const { seq: from, root: parent } = delayed.tip.head;
				for (let i = from; i < frozen.seq; i++) {
					live();
					if (streaming)
						await delayed.accept(journal.confirmedRow(i + 1), true);
					else await delayed.accept({ row: copy.rows[i], ack: copy.acks[i] });
				}
				live();
				const tip = delayed.receipt(frozen),
					{ ackRoot } = delayed.tip;
				check(
					delayed.publications === STOP_DAY.count &&
						early.publications === STOP_DAY.count &&
						same(early.receipt(frozen), tip) &&
						ackRoot === early.tip.ackRoot &&
						ackRoot === copy.ackRoot,
					"MISMATCH",
				);
				send(
					{ type: "CAUGHT_UP", from, parent, tip, complete: true },
					"checked",
				);
				await Promise.all([early.close(), delayed.close()]);
				live();
				return Object.freeze({ ...tip, ackRoot });
			}, signal);
		} catch (error) {
			fail(error);
			throw error;
		}
	}
	return Object.freeze({
		checkpoint,
		flush,
		cold,
		close,
		progress: () => ({
			prefixRevisions,
			suffixRevisions: delayed.publications - prefixRevisions,
		}),
	});
}
