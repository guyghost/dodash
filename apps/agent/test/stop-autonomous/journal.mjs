import { isDeepStrictEqual as same } from "node:util";
import { autonomousPolicy, snapshotAutonomousAllocation } from "@dodash/models";
import {
	check,
	decode,
	encode,
	veto as isVeto,
	terminal,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { transferWaitingSlice } from "./control.mjs";
import { tail, verifyDebit, verifyGroup } from "./journal-budget.mjs";
import {
	acknowledge,
	apply,
	inspectJournal,
	readAck,
	readTip,
	receipt,
	rowAt,
} from "./journal-proof.mjs";
import { journalSql } from "./journal-sql.mjs";

const clone = (value) => decode(encode(value));
const confirmed = (t) =>
	t.head.seq > 0 && (terminal(t.head.state) || t.ackSeq === t.head.seq);
const reserving = (e) => e.type === "RESERVE" || e.type === "RESERVE_L2";
function sameHead(left, right) {
	check(
		left?.seq === right.seq &&
			left.root === right.root &&
			left.owner === right.owner,
		"CONFLICT",
	);
}
export function createAutonomousJournal(
	storage,
	{ owner, now = Date.now, allocation: supplied } = {},
) {
	const allocation = snapshotAutonomousAllocation(supplied);
	const db = journalSql(storage);
	const read = () => readTip(db);
	const head = () => read().head;
	function projection() {
		const t = read();
		return { head: t.head, confirmed: confirmed(t) };
	}
	// Observing an owner string (even on a confirmed head) is never a lease.
	// Only this instance's successful SIMULATE or cold RECOVER can acquire it.
	let replayRoot = null,
		cursor = read(),
		acquired = false;
	function guard(expected = cursor.head) {
		const current = read();
		check(acquired, "CONFLICT");
		sameHead(cursor.head, current.head);
		sameHead(expected, current.head);
		check(
			owner && owner === current.head.owner && !terminal(current.head.state),
			"CONFLICT",
		);
		check(confirmed(current), "UNCERTAIN");
		return current.head;
	}
	function verify(tip, records) {
		const actual = read();
		check(same(actual, tip), "CONFLICT");
		for (const { row, entries, debit } of records) {
			verifyDebit(db, debit);
			check(same(rowAt(db, row.seq), row));
			db.ledger(entries, row.seq, false);
		}
	}
	// Phase 1 is durable before *any* ACK is written. Only an uninterrupted
	// owner can confirm, and a STOP can win during either synchronization.
	async function commit(
		input,
		{
			independent = false,
			recovery = false,
			group = null,
			expected = null,
		} = {},
	) {
		const records = [];
		let publication;
		let tip;
		storage.transactionSync(() => {
			const before = read();
			const state = before.head.state;
			if (expected) sameHead(expected, before.head);
			check(!terminal(state), "CONFLICT");
			if (!independent) {
				sameHead(cursor.head, before.head);
				if (recovery) check(owner && owner !== state.owner, "CONFLICT");
				else if (before.head.seq) guard();
				else
					check(
						input[0].event.type === "SIMULATE" &&
							owner &&
							input[0].event.owner === owner,
						"CONFLICT",
					);
			}
			tip = before;
			for (const { event, payload } of input) {
				const result = apply(tip, event, payload, allocation);
				if (result.row.state.code === "PUBLISHED") publication = tip.head.state;
				if (result.debit) {
					const { seq, body, stamp } = result.debit;
					db.write("INSERT INTO aj_budget VALUES(?,?,?)", seq, body, stamp);
				}
				db.insert(result.row);
				db.ledger(result.entries, result.row.seq, true);
				records.push(result);
				tip = result.tip;
			}
			if (group) verifyGroup(before, records, group, allocation, now());
			if (recovery && tip.head.state.code === "RECOVERED")
				transferWaitingSlice(storage, before.head, tip.head);
			db.replace(before.head.seq ? before : null, tip);
		});
		// PUBLISH advances closeAt. Check the original deadline at both
		// synchronization barriers, not the next revision's deadline.
		function timely() {
			if (!publication) return;
			const at = now();
			check(
				at >= tip.head.state.lastAt &&
					at < publication.closeAt + autonomousPolicy.publishMs &&
					at < publication.watchUntil &&
					at < publication.leaseUntil &&
					(publication.nextAt === null ||
						at < publication.nextAt ||
						(at === publication.nextAt && at === tip.head.state.publishedAt)),
				"UNCERTAIN",
			);
		}
		await storage.sync();
		verify(tip, records);
		timely();
		if (!terminal(tip.head.state)) {
			const receipts = [];
			storage.transactionSync(() => {
				const before = tip;
				verify(before, records);
				for (const { row } of records) {
					const ack = receipt(row);
					tip = acknowledge(tip, row, ack);
					db.write(
						"INSERT INTO aj_ack VALUES(?,?,?,?)",
						ack.seq,
						ack.root,
						ack.time,
						tip.ackRoot,
					);
					receipts.push({ ack, seal: tip.ackRoot });
				}
				db.replace(before, tip);
			});
			await storage.sync();
			verify(tip, records);
			for (const entry of receipts)
				check(same(readAck(db, entry.ack.seq), entry));
		}
		timely();
		cursor = tip;
		if (terminal(tip.head.state)) acquired = false;
		else if (recovery || input[0].event.type === "SIMULATE") acquired = true;
		return clone(tip.head);
	}
	async function append(event, payload = null) {
		check(
			!reserving(event) &&
				!["RECOVER", "WATCH", "ARM", "RESET"].includes(event.type),
		);
		if (event.type === "RECONCILED") {
			check(replayRoot && replayRoot === guard().root, "UNCERTAIN");
			replayRoot = null;
		}
		return commit([clone({ event, payload })]);
	}
	async function veto(event) {
		check(isVeto(event));
		if (terminal(head().state)) return head();
		return commit([clone({ event, payload: null })], { independent: true });
	}
	function history(at = now()) {
		return tail(read().history ?? [], at);
	}
	async function reserveGroup(events, group) {
		check(
			Array.isArray(events) &&
				[1, 2].includes(events.length) &&
				events.every(reserving) &&
				Array.isArray(group),
		);
		const attempts = clone(group);
		await commit(clone(events.map((event) => ({ event, payload: null }))), {
			group: attempts,
		});
		guard();
		return attempts;
	}
	async function renew(expected, watchUntil) {
		check(expected);
		return commit(
			[{ event: { type: "WATCH", now: now(), watchUntil }, payload: null }],
			{ expected },
		);
	}
	async function recover(at = now(), verify) {
		const proof = snapshot();
		const { head } = proof;
		check(
			owner && owner !== head.owner && head.seq > 0 && !terminal(head.state),
			"CONFLICT",
		);
		let verified = false;
		if (proof.acks.length === head.seq && typeof verify === "function") {
			try {
				verified = (await verify(proof)) === true;
			} catch {
				/* No economic proof: halt, never transfer authority. */
			}
		}
		sameHead(head, read().head);
		inspectJournal(db, proof, allocation);
		return commit(
			[
				{
					event: { type: "RECOVER", owner, verified, now: Math.max(at, now()) },
					payload: null,
				},
			],
			{ recovery: true, expected: head },
		);
	}
	function snapshot() {
		return inspectJournal(db, null, allocation);
	}
	// Rescan every row, debit and ACK after the offline verifier has returned.
	// Never use a partial replay as permission to close a later revision.
	async function verifyReplay(verify) {
		const copy = snapshot();
		const result = await verify(copy);
		inspectJournal(db, copy, allocation);
		if (copy.head.state.status === "verifying") {
			sameHead(copy.head, guard());
			check(
				copy.acks.length === copy.head.seq &&
					result.head === copy.head.root &&
					result.ackRoot === copy.ackRoot,
				"UNCERTAIN",
			);
			replayRoot = copy.head.root;
		}
		return result;
	}
	function confirmedRow(seq) {
		check(Number.isSafeInteger(seq) && seq > 0 && seq <= read().ackSeq);
		const row = rowAt(db, seq);
		const { ack } = readAck(db, seq);
		check(same(ack, receipt(row)), "UNCERTAIN");
		return { row, ack };
	}
	function page(after, limit = 1) {
		check(
			Number.isSafeInteger(after) &&
				after >= 0 &&
				Number.isSafeInteger(limit) &&
				limit > 0 &&
				limit <= 8,
		);
		const saved = head();
		check(after <= saved.seq);
		const rows = [];
		for (let seq = after + 1; seq <= Math.min(saved.seq, after + limit); seq++)
			rows.push(rowAt(db, seq));
		sameHead(saved, head());
		return rows;
	}
	return {
		allocation,
		head,
		projection,
		guard,
		append,
		veto,
		snapshot,
		verifyReplay,
		confirmedRow,
		page,
		reserveGroup,
		renew,
		recover,
		history,
	};
}
