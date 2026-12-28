// Offline DAY only. The signed journal owns storage, owner CAS, slice and veto
// checks. Its binding must come from the private grant, never from row one.
import { isDeepStrictEqual as same } from "node:util";
import { resolvePaperStopAutonomous } from "@dodash/models";
import { replaySignedStep } from "../../scripts/paper-stop-autonomous-audit.mjs";
import { requireProof as check } from "../../scripts/paper-stop-autonomous-proof.mjs";
import {
	confirm,
	initialTip,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { isConsumedSignedBinding } from "./signed-admission.mjs";
import { validateSignedSnapshot } from "./signed-journal.mjs";

// Only these short-lived verifier closures can witness a replay or recovery.
const verifiers = new WeakMap();
export function isSignedVerifier(fn, journal, operation) {
	const pin = verifiers.get(fn);
	return !!pin && pin.journal === journal && pin.operation === operation;
}
async function verify(journal, operation, checkCopy, at) {
	verifiers.set(checkCopy, { journal, operation });
	try {
		return await (operation === "recover"
			? journal.recover(at, checkCopy)
			: journal.verifyReplay(checkCopy));
	} finally {
		verifiers.delete(checkCopy);
	}
}

function bound(journal, binding) {
	check(
		isConsumedSignedBinding(binding) &&
			same(journal.allocation, binding.payload.allocation),
		"INVALID_CONFIG",
	);
}
// One native process per follower. Never re-admit at the recovery clock: the
// reducer checks the original ARM time, then each event's own deadlines.
function follower(binding) {
	let tip = initialTip(),
		ctx,
		closed = false;
	const owners = new Set();
	async function accept({ row, ack }) {
		const { seq, root, event, state } = row;
		const prior = tip.head.state;
		check(
			!closed &&
				seq === tip.head.seq + 1 &&
				same(ack, { seq, root, time: event.now }),
			"UNCERTAIN",
		);
		check(
			same(resolvePaperStopAutonomous(prior, event), state),
			"INVALID_JOURNAL",
		);
		if (seq === 1 || event.type === "RECOVER") {
			check(
				state.owner &&
					!owners.has(state.owner) &&
					state.generation === prior.generation + 1,
				"CONFLICT",
			);
			owners.add(state.owner);
		} else
			check(
				state.owner === prior.owner &&
					state.generation ===
						prior.generation +
							Number(state.code === "SOLD" || state.code === "PUBLISHED"),
				"CONFLICT",
			);
		const next = confirm(
			{ ...tip, head: { seq, root, state, owner: state.owner } },
			ack,
		);
		const result = await replaySignedStep(ctx, { ...row, head: root }, binding);
		ctx = result.state;
		if (closed) {
			await ctx.engine.close();
			throw Error("STOP");
		}
		tip = next;
	}
	function receipt(target) {
		check(
			!closed &&
				ctx &&
				same(tip.head, target) &&
				ctx.head === target.root &&
				same(ctx.control, target.state),
			"MISMATCH",
		);
		return {
			seq: target.seq,
			head: target.root,
			bookHash: ctx.control.bookHash,
			ackAt: tip.time,
		};
	}
	async function close() {
		closed = true;
		await ctx?.engine.close();
	}
	return {
		accept,
		receipt,
		close,
		get context() {
			return ctx;
		},
		get tip() {
			return tip;
		},
	};
}
async function replay(copy, binding, signal, recovering = false) {
	signal?.throwIfAborted();
	const { head, rows, acks, ackRoot } = copy;
	check(
		validateSignedSnapshot(copy, binding) === true &&
			head.seq > 0 &&
			head.seq === acks.length &&
			head.seq === rows.length &&
			!head.state.inFlight.length &&
			(["waiting", "watching"].includes(head.state.status) ||
				(!recovering &&
					head.state.status === "verifying" &&
					rows.at(-1).event.type === "FINISH")),
		"UNCERTAIN",
	);
	const reader = follower(binding);
	signal?.addEventListener("abort", reader.close, { once: true });
	try {
		for (const [index, row] of rows.entries()) {
			signal?.throwIfAborted();
			await reader.accept({ row, ack: acks[index] });
		}
		signal?.throwIfAborted();
		reader.receipt(head);
		check(reader.tip.ackRoot === ackRoot, "INVALID_JOURNAL");
		return reader;
	} catch (error) {
		await reader.close();
		throw error;
	} finally {
		signal?.removeEventListener("abort", reader.close);
	}
}
async function cold(journal, binding, signal, early) {
	bound(journal, binding);
	let witness;
	const result = await verify(journal, "verifyReplay", async (copy) => {
		// Check the independent FINISH witness *before* the journal can issue
		// a one-use reconciliation right. A cold scan alone is not sufficient.
		if (early || copy.head.state.status === "verifying") {
			check(
				early && same(early.head, copy.head) && early.ackRoot === copy.ackRoot,
				"MISMATCH",
			);
		}
		const reader = await replay(copy, binding, signal);
		try {
			witness = Object.freeze({
				...reader.receipt(copy.head),
				ackRoot: reader.tip.ackRoot,
			});
			return witness;
		} finally {
			await reader.close();
			signal?.throwIfAborted();
		}
	});
	check(witness && same(result, witness), "UNCERTAIN");
	return witness;
}
export function coldSignedReplay(journal, binding, signal) {
	return cold(journal, binding, signal);
}
export function createSignedAudit(journal, binding) {
	bound(journal, binding);
	const reader = follower(binding);
	let pending = Promise.resolve();
	function checkpoint(target) {
		const frozen = structuredClone(target);
		pending = pending
			.then(async () => {
				check(
					Number.isSafeInteger(frozen.seq) && frozen.seq > reader.tip.head.seq,
					"INVALID_JOURNAL",
				);
				while (reader.tip.head.seq < frozen.seq)
					await reader.accept(journal.confirmedRow(reader.tip.head.seq + 1));
				return reader.receipt(frozen);
			})
			.catch(async (error) => {
				await reader.close();
				throw error;
			});
		return pending;
	}
	return Object.freeze({
		checkpoint,
		flush: () => pending,
		close: reader.close,
		async cold(signal) {
			await pending;
			return cold(journal, binding, signal, reader.tip);
		},
	});
}
export async function recoverSignedRuntime(journal, binding, at, signal) {
	bound(journal, binding);
	let reader;
	try {
		signal?.throwIfAborted();
		const next = await verify(
			journal,
			"recover",
			async (copy) => {
				reader = await replay(copy, binding, signal, true);
				return !signal?.aborted;
			},
			at,
		);
		check(
			reader &&
				next.state.code === "RECOVERED" &&
				next.seq === reader.tip.head.seq + 1 &&
				!signal?.aborted,
			"UNCERTAIN",
		);
		await reader.accept(journal.confirmedRow(next.seq));
		reader.receipt(next);
		check(same(next, journal.guard()) && !signal?.aborted, "CONFLICT");
		return reader.context;
	} catch (error) {
		await reader?.close();
		throw error;
	}
}
