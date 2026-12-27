// Offline verifier only: the worker cannot attest its own economic calculation.
import { isDeepStrictEqual as same } from "node:util";
import { replayStep } from "../../scripts/paper-stop-autonomous-audit.mjs";
import { requireProof as check } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { validateAutonomousSnapshot } from "../../scripts/paper-stop-autonomous-store-proof.mjs";

async function replay(copy, signal) {
	const { head, rows, acks } = copy;
	check(
		validateAutonomousSnapshot(copy) &&
			head.seq === acks.length &&
			head.state.mode === "DAY" &&
			head.state.simulated &&
			["watching", "waiting", "verifying"].includes(head.state.status) &&
			!head.state.inFlight.length,
		"UNCERTAIN",
	);
	let ctx;
	const cancel = () => {
		void ctx?.engine.close();
	};
	signal?.addEventListener("abort", cancel, { once: true });
	try {
		for (const row of rows) {
			signal?.throwIfAborted();
			const { state } = await replayStep(ctx, {
				...row,
				head: row.root,
				manifest: row.state.hash,
				ackAt: acks[row.seq - 1].time,
				generation: 1,
			});
			ctx = state;
		}
		signal?.throwIfAborted();
		check(ctx.head === head.root && same(ctx.control, head.state));
		return ctx;
	} catch (error) {
		await ctx?.engine.close();
		throw error;
	} finally {
		signal?.removeEventListener("abort", cancel);
	}
}
export async function coldAutonomousReplay(journal, signal) {
	return journal.verifyReplay(async (first) => {
		const ctx = await replay(first, signal);
		try {
			const { head, acks, ackRoot } = first;
			return {
				seq: head.seq,
				head: ctx.head,
				bookHash: ctx.control.bookHash,
				ackAt: acks.at(-1).time,
				ackRoot,
			};
		} finally {
			await ctx.engine.close();
		}
	});
}
// Local read-only follower. Checkpoints consume only the unseen suffix; the
// independent end-of-day replay always starts from zero and checks every ACK.
export function createLocalAudit(journal) {
	let prefix,
		pending = Promise.resolve(),
		closed = false;
	function checkpoint(target) {
		check(!closed, "UNCERTAIN");
		pending = pending.then(async () => {
			check(!closed && target.seq > (prefix?.seq ?? 0));
			let ackAt;
			while ((prefix?.seq ?? 0) < target.seq) {
				const { row, ack } = journal.confirmedRow((prefix?.seq ?? 0) + 1);
				ackAt = ack.time;
				check(!closed && row && row.seq <= target.seq);
				const { state } = await replayStep(prefix, {
					...row,
					head: row.root,
					manifest: row.state.hash,
					generation: 1,
				});
				prefix = state;
				if (closed) {
					await prefix.engine.close();
					throw Error("STOP");
				}
			}
			check(
				prefix.head === target.root &&
					prefix.control.bookHash === target.state.bookHash,
			);
			return {
				seq: prefix.seq,
				head: prefix.head,
				bookHash: prefix.control.bookHash,
				ackAt,
			};
		});
		return pending;
	}
	async function close() {
		closed = true;
		await prefix?.engine.close();
	}
	return {
		checkpoint,
		close,
		cold: (signal) => coldAutonomousReplay(journal, signal),
	};
}
// A recovered owner is usable only with the native session reconstructed from
// the same prefix. A SQL integrity check alone cannot create a usable runtime.
export async function recoverAutonomousRuntime(journal, at, signal) {
	let ctx;
	try {
		const next = await journal.recover(at, async (copy) => {
			ctx = await replay(copy, signal);
			return !signal?.aborted;
		});
		check(
			ctx && next.state.code === "RECOVERED" && !signal?.aborted,
			"UNCERTAIN",
		);
		check(next.seq === ctx.seq + 1 && same(journal.guard(), next), "CONFLICT");
		return { ...ctx, head: next.root, seq: next.seq, control: next.state };
	} catch (error) {
		await ctx?.engine.close();
		throw error;
	}
}
