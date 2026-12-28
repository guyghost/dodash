import { isDeepStrictEqual as same } from "node:util";
import { resolvePaperStopAutonomous } from "@dodash/models";
import {
	check,
	confirm,
	digest,
	initialTip,
	transition,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { effects, verifyDebit } from "./journal-budget.mjs";

// Keep the P2.1z economic chain and ACK domain byte-compatible. A journal
// entry is not an ACK. Rebuild the attempt, owner and sale ledgers from model
// transitions, including reservations that were never answered.
export function apply(tip, event, payload, allocation, reduce = transition) {
	check(
		event.type !== "SIMULATE" ||
			event.mode === "DAY" ||
			(event.mode === "EARLY" && reduce !== transition),
	);
	const state = resolvePaperStopAutonomous(tip.head.state, event);
	const result = reduce(tip, event, state, payload, true);
	const { seq, root } = result.tip.head;
	const row = { seq, root, event, state, payload };
	const { history, budgetRoot, debit } = effects(tip, row, allocation);
	return { ...result, row, debit, tip: { ...result.tip, history, budgetRoot } };
}
export function receipt(row) {
	return { seq: row.seq, root: row.root, time: row.event.now };
}
export function acknowledge(tip, row, ack) {
	check(same(ack, receipt(row)));
	return {
		...tip,
		...confirm(
			{
				...tip,
				head: {
					seq: row.seq,
					root: row.root,
					state: row.state,
					owner: row.state.owner ?? "",
				},
			},
			ack,
		),
	};
}
export function readAck(db, seq) {
	const a = db.one(
		"SELECT root,time,seal,instr(root,char(0)) OR instr(seal,char(0)) AS truncated FROM aj_ack WHERE seq=?",
		seq,
	);
	check(a);
	return { ack: { seq, root: a.root, time: a.time }, seal: a.seal };
}
// Per signed owner, a single FINISH may be checked and spent once. Preserve
// only the five expected scalars and live signal, not the full DAY snapshot.
export function signedFinishProof(current, streaming = false) {
	let started = false,
		permit;
	function live(expected, signal) {
		check(signal instanceof AbortSignal && !signal.aborted, "UNCERTAIN");
		check(same(current(), expected), "MISMATCH");
		check(!signal.aborted, "UNCERTAIN");
	}
	async function verify(copy, signal, verifyCopy, rescan) {
		check(!started, "UNCERTAIN");
		started = true;
		const { head, acks, ackRoot, rows } = copy;
		check(
			head.state.status === "verifying" &&
				(streaming
					? copy.lastType === "FINISH" && copy.ackSeq === head.seq
					: rows.at(-1)?.event.type === "FINISH" && acks.length === head.seq),
			"UNCERTAIN",
		);
		const expected = {
			seq: head.seq,
			head: head.root,
			bookHash: head.state.bookHash,
			ackAt: streaming ? copy.time : acks.at(-1).time,
			ackRoot,
		};
		live(expected, signal);
		const result = await verifyCopy(copy);
		check(same(result, expected), "MISMATCH");
		live(expected, signal);
		if (streaming) await rescan(copy);
		else rescan(copy);
		live(expected, signal);
		permit = { expected, signal };
		return result;
	}
	function spend(event, payload) {
		const proof = permit;
		permit = null;
		check(proof, "UNCERTAIN");
		const { expected, signal } = proof;
		const { ackRoot, ...receipt } = expected;
		check(
			event.verified === true &&
				event.hash === receipt.bookHash &&
				same(payload, { early: receipt, cold: receipt, ackRoot, closed: true }),
			"MISMATCH",
		);
		live(expected, signal);
		return signal;
	}
	return { verify, spend };
}
export function readTip(db) {
	const saved = db.read();
	const tip = saved ?? initialTip();
	const { head, ackSeq, ackRoot, time } = tip;
	const { seq, root, state } = head;
	const ends = db.one(
		"SELECT max(seq) AS economic,(SELECT max(seq) FROM aj_ack) AS confirmed FROM aj_log",
	);
	check(
		(ends.economic ?? 0) === seq &&
			(ends.confirmed ?? 0) === ackSeq &&
			ackSeq <= seq,
	);
	if (seq) {
		const last = db.one(
			"SELECT root,instr(root,char(0)) AS truncated FROM aj_log WHERE seq=?",
			seq,
		);
		check(last?.root === root && head.owner === (state.owner ?? ""));
	}
	if (ackSeq) {
		const { ack, seal } = readAck(db, ackSeq);
		check(ack.time === time && seal === ackRoot);
		if (seq === ackSeq) check(ack.root === root);
	} else check(ackRoot === initialTip().ackRoot && time === 0);
	return tip;
}
export function rowAt(db, seq) {
	const row = db.row(seq);
	const prior =
		seq === 1
			? initialTip().head.root
			: db.one(
					"SELECT root,instr(root,char(0)) AS truncated FROM aj_log WHERE seq=?",
					seq - 1,
				)?.root;
	check(
		prior &&
			digest([prior, seq, row.event, row.state, row.payload]) === row.root,
	);
	return row;
}
// In comparison mode stream one row at a time against the supplied proof;
// never materialize two full snapshots on a cold hand-off.
export function inspectJournal(
	db,
	compare = null,
	allocation,
	reduce = transition,
) {
	return scanJournal(db, compare, allocation, reduce, false).next().value;
}
// workerd: at most one economic row is materialized. Each checkpoint yields
// to the storage gate so an independent STOP and deadline can preempt a scan.
export async function inspectEarlyJournal(
	db,
	allocation,
	reduce,
	pause,
	compare,
) {
	const scan = scanJournal(db, null, allocation, reduce, true);
	for (;;) {
		const step = scan.next();
		if (step.done) {
			if (compare) check(same(compare, step.value));
			return step.value;
		}
		await pause();
	}
}
function* scanJournal(db, compare, allocation, reduce, streaming) {
	let lastType;
	const saved = readTip(db),
		rows = [],
		acks = [];
	let tip = initialTip(),
		entries = 0,
		budgets = 0;
	for (let seq = 1; seq <= saved.head.seq; seq++) {
		if (streaming && seq % 64 === 0) yield;
		const row = db.row(seq);
		lastType = row.event.type;
		const savedDebit = db.one("SELECT body FROM aj_budget WHERE seq=?", seq);
		const pinned = savedDebit && JSON.parse(savedDebit.body).allocation;
		if (savedDebit) check(same(pinned, allocation), "BUDGET");
		const result = apply(tip, row.event, row.payload, pinned, reduce);
		if (result.debit) {
			verifyDebit(db, result.debit);
			budgets++;
		}
		check(same(result.row, row));
		entries += db.ledger(result.entries, seq, false);
		tip = result.tip;
		if (compare) check(same(compare.rows[seq - 1], row));
		else if (!streaming) rows.push(row);
		if (seq <= saved.ackSeq) {
			const { ack, seal } = readAck(db, seq);
			tip = acknowledge(tip, row, ack);
			check(tip.ackRoot === seal);
			if (compare) check(same(compare.acks[seq - 1], ack));
			else if (!streaming) acks.push(ack);
		}
	}
	const { head, ackRoot, ackSeq } = saved;
	check(same(tip, saved));
	const counts = db.one(
		`SELECT (SELECT count(*) FROM aj_budget) AS budgets,(SELECT count(*) FROM aj_unique) AS entries,(SELECT count(*) FROM aj_ack) AS receipts,(SELECT count(*) FROM aj_log) AS events,(SELECT count(*) FROM aj_chunk) AS parts,(SELECT coalesce(sum(parts),0) FROM aj_log) AS expected`,
	);
	check(
		budgets === counts.budgets &&
			entries === counts.entries &&
			ackSeq === counts.receipts &&
			head.seq === counts.events &&
			counts.parts === counts.expected,
	);
	check(same(saved, readTip(db)));
	if (streaming) return { ...saved, lastType };
	if (compare) {
		check(
			same(compare.head, head) &&
				compare.ackRoot === ackRoot &&
				compare.rows.length === head.seq &&
				compare.acks.length === ackSeq,
		);
		return compare;
	}
	return { head, rows, acks, ackRoot };
}
