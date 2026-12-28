// Private EARLY proof ports. Only these closures may attest a cold transfer
// or spend FINISH; neither an actor event nor a callback supplied by an RPC can.
import { isDeepStrictEqual as same } from "node:util";
import {
	resolveEarlyReplayCut,
	resolvePaperStopAutonomous,
} from "@dodash/models";
import {
	check,
	earlyTransition,
	initialTip,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { boundedRelease, withinRelease } from "./control-limit.mjs";
import { isEarlyProducer, isEarlyReaders } from "./early-engine.mjs";
import { isEarlyJournal } from "./early-journal.mjs";
import { replayAutonomousEconomy, replayEconomy } from "./early-replay.mjs";
import { acknowledge, apply } from "./journal-proof.mjs";
import { streamingReplayQueue } from "./signed-replay.mjs";

const attached = new WeakSet();
const verifiers = new WeakMap();
export function isEarlyVerifier(fn, journal, operation) {
	const entry = verifiers.get(fn);
	return !!entry && entry.journal === journal && entry.operation === operation;
}
async function verify(journal, operation, fn, signal, at) {
	verifiers.set(fn, { journal, operation });
	try {
		return await (operation === "recover"
			? journal.recover(at, fn, signal)
			: journal.verifyReplay(fn, signal));
	} finally {
		verifiers.delete(fn);
	}
}

// A fresh reader per lane. Reconstruct the economic chain, budget, ACK seal,
// sales and account movements without retaining a day's prices in memory.
function follower(binding, engine) {
	let tip = initialTip(),
		closed = false,
		publications = 0;
	const ctx = replayEconomy(engine, false);
	const reduce = (prior, event, state, payload) =>
		earlyTransition(binding, prior, event, state, payload);
	async function accept({ row, ack, seal }) {
		check(!closed && tip.head.seq + 1 === row.seq, "UNCERTAIN");
		const step = apply(
			tip,
			row.event,
			row.payload,
			binding.payload.allocation,
			reduce,
		);
		check(same(step.row, row));
		const next = acknowledge(step.tip, row, ack);
		check(next.ackRoot === seal);
		if (row.seq === 1) {
			// The economic transition above has checked the complete origin against the
			// independently authenticated binding (or the fixed qualification vector).
			ctx.seq = 1;
			ctx.control = row.state;
			ctx.head = row.root;
		} else {
			const result = await replayAutonomousEconomy(ctx, {
				...row,
				head: row.root,
			});
			if (result.published) publications++;
		}
		check(!closed, "STOP");
		tip = next;
	}
	function receipt(target) {
		check(
			!closed &&
				same(tip.head, target) &&
				ctx.head === target.root &&
				same(ctx.control, target.state) &&
				engine.matches(target.state),
			"MISMATCH",
		);
		return {
			seq: target.seq,
			head: target.root,
			bookHash: target.state.bookHash,
			ackAt: tip.time,
		};
	}
	return {
		accept,
		receipt,
		close() {
			closed = true;
			return engine.close();
		},
		get tip() {
			return tip;
		},
		get publications() {
			return publications;
		},
		context: ctx,
	};
}
export function createEarlyAudit({ journal, binding, lanes, now, onFailure }) {
	check(Array.isArray(lanes) && lanes.length === 2, "INVALID_CONFIG");
	const first = lanes[0],
		second = lanes[1];
	check(
		isEarlyJournal(journal, binding) &&
			!attached.has(journal) &&
			isEarlyReaders(first, second) &&
			typeof onFailure === "function" &&
			typeof now === "function",
		"INVALID_CONFIG",
	);
	attached.add(journal);
	const readers = [first, second].map((engine) => follower(binding, engine));
	return streamingReplayQueue(
		{
			journal,
			now,
			onFailure,
			reader: () => readers.shift(),
			verifyFinal: (fn, signal) => verify(journal, "verifyReplay", fn, signal),
		},
		resolveEarlyReplayCut,
	);
}

// Recovery is deliberately smaller than a normal day. Beyond this prefix a
// single bounded invocation cannot safely rebuild the producer AND two new
// readers with headroom for supervision, teardown and pending dispatch.
const maxRecoveryCalls = 150;
export async function recoverEarlyRuntime(
	journal,
	binding,
	engine,
	now,
	signal,
) {
	check(
		isEarlyJournal(journal, binding) &&
			isEarlyProducer(engine) &&
			typeof now === "function",
		"INVALID_CONFIG",
	);
	const reader = follower(binding, engine);
	try {
		const at = now();
		const { state } = journal.head();
		const duration = Math.min(
			120000,
			state.dueAt - at,
			state.watchUntil - at,
			state.leaseUntil - at,
		);
		return await boundedRelease(
			duration,
			async (active) => {
				const next = await verify(
					journal,
					"recover",
					async (copy, owner) => {
						const { head, ackSeq, ackRoot } = copy;
						check(
							head.seq === ackSeq &&
								!head.state.inFlight.length &&
								["waiting", "watching"].includes(head.state.status),
							"UNCERTAIN",
						);
						let calls = 0;
						for (let seq = 1; seq <= head.seq; seq++) {
							check(withinRelease(active), "EXPIRED");
							const entry = journal.confirmedRow(seq);
							if (
								["GRID_VERIFIED", "BOOK", "PUBLISH"].includes(
									entry.row.event.type,
								)
							)
								check(++calls <= maxRecoveryCalls, "INCOMPLETE");
							await reader.accept(entry);
						}
						check(
							same(reader.tip.head, head) && reader.tip.ackRoot === ackRoot,
						);
						// Do not persist a transfer to an engine of a different owner or epoch.
						const proposed = resolvePaperStopAutonomous(head.state, {
							type: "RECOVER",
							owner,
							verified: true,
							now: now(),
						});
						return (
							withinRelease(active) &&
							proposed.code === "RECOVERED" &&
							engine.matches(proposed)
						);
					},
					active,
					at,
				);
				check(
					next.state.code === "RECOVERED" && withinRelease(active),
					"UNCERTAIN",
				);
				await reader.accept(journal.confirmedRow(next.seq));
				reader.receipt(next);
				check(same(journal.guard(), next) && withinRelease(active), "CONFLICT");
				return reader.context;
			},
			signal,
		);
	} catch (error) {
		await reader.close();
		throw error;
	}
}
