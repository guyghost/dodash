import { isDeepStrictEqual as same } from "node:util";
import { autonomousPolicy, snapshotAutonomousAllocation } from "@dodash/models";
import { isEarlyPolicy } from "#early-journal";
import { isSignedPolicy } from "#signed-journal";
import {
	check,
	decode,
	encode,
	veto as isVeto,
	terminal,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { signedJournalFence, transferWaitingSlice } from "./control.mjs";
import { withinRelease } from "./control-limit.mjs";
import { tail, verifyDebit, verifyGroup } from "./journal-budget.mjs";
import {
	acknowledge,
	apply,
	inspectEarlyJournal,
	inspectJournal,
	readAck,
	readTip,
	receipt,
	rowAt,
	signedFinishProof,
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
export function createAutonomousJournal(storage, options) {
	return openEconomicJournal(storage, options);
}
// Internal shared mechanics. Only the private signed adapter has the validated
// proof policy and owns its grant. Legacy options cannot select that policy.
export function openEconomicJournal(
	storage,
	{ owner, now = Date.now, allocation: supplied } = {},
	policy,
) {
	const early = isEarlyPolicy(policy);
	check(
		policy === undefined || early || isSignedPolicy(policy),
		"INVALID_CONFIG",
	);
	const allocation = snapshotAutonomousAllocation(supplied);
	const db = journalSql(storage);
	const fence = policy && signedJournalFence(storage);
	const read = () => {
		const tip = readTip(db);
		if (tip.head.seq) {
			if (early) policy.validate(tip.head.state);
			else
				check(
					tip.head.state.mode !== "EARLY" &&
						tip.head.state.simulated === !policy,
					"INVALID_JOURNAL",
				);
		}
		return tip;
	};
	const head = () => read().head;
	function projection() {
		const t = read();
		return { head: t.head, confirmed: confirmed(t) };
	}
	// Observing an owner string (even on a confirmed head) is never a lease.
	// Only a confirmed genesis or a verified cold RECOVER can acquire it.
	let replayRoot = null,
		wroteGenesis = false,
		cursor = read(),
		acquired = false;
	function guard(expected = cursor.head) {
		const current = read();
		check(acquired, "CONFLICT");
		fence?.active();
		sameHead(cursor.head, current.head);
		sameHead(expected, current.head);
		check(
			owner && owner === current.head.owner && !terminal(current.head.state),
			"CONFLICT",
		);
		check(confirmed(current), "UNCERTAIN");
		return current.head;
	}
	const finish =
		policy &&
		signedFinishProof(() => {
			const { seq, root, state } = guard();
			const { row, ack, seal } = confirmedRow(seq);
			check(
				row.event.type === "FINISH" &&
					state.status === "verifying" &&
					same(row.state, state) &&
					ack.root === root,
				"UNCERTAIN",
			);
			return {
				seq,
				head: root,
				bookHash: state.bookHash,
				ackAt: ack.time,
				ackRoot: seal,
			};
		}, early);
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
			arming = false,
			waiting,
			group = null,
			expected = null,
			finishSignal,
		} = {},
	) {
		const records = [];
		const watching = input[0].event.type === "WATCH";
		let publication, rebased;
		let lastAt = input[0].event.now;
		function active() {
			if (!fence || independent) return;
			if (finishSignal) check(withinRelease(finishSignal), "EXPIRED");
			fence.active();
			if (arming || recovery || watching) {
				const at = now();
				check(Number.isSafeInteger(at) && at >= lastAt, "INVALID_TIME");
				lastAt = at;
				if (arming) {
					fence.fresh();
					policy.timely(at);
				}
				if (recovery) check(at < cursor.head.state.dueAt, "EXPIRED");
				if (watching || (early && recovery))
					check(
						at < cursor.head.state.watchUntil &&
							at < cursor.head.state.leaseUntil,
						"WATCH_LOST",
					);
				if (rebased) fence.waiting(tip.head, rebased);
			}
		}
		let tip;
		storage.transactionSync(() => {
			const before = read();
			const state = before.head.state;
			active();
			if (arming) {
				check(before.head.seq === 0, "CONFLICT");
				inspectJournal(db, null, allocation, policy.reduce);
			}
			if (expected) sameHead(expected, before.head);
			check(!terminal(state), "CONFLICT");
			if (!independent) {
				sameHead(cursor.head, before.head);
				if (recovery) check(owner && owner !== state.owner, "CONFLICT");
				else if (before.head.seq) guard();
				else if (policy)
					check(
						arming &&
							(input[0].event.manifest ?? input[0].event).owner === owner,
						"CONFLICT",
					);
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
				const result = apply(tip, event, payload, allocation, policy?.reduce);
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
			if (fence && ["WATCH", "RECOVERED"].includes(tip.head.state.code))
				rebased = fence.rebase(before.head, tip.head, waiting);
			else if (recovery && tip.head.state.code === "RECOVERED")
				transferWaitingSlice(storage, before.head, tip.head);
			db.replace(before.head.seq ? before : null, tip);
		});
		if (arming) wroteGenesis = true;
		// PUBLISH advances closeAt. Check the original deadline at both
		// synchronization barriers, not the next revision's deadline.
		try {
			function timely() {
				active();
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
			if (waiting)
				check((await storage.getAlarm()) === waiting.at, "UNCERTAIN");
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
				if (waiting)
					check((await storage.getAlarm()) === waiting.at, "UNCERTAIN");
				verify(tip, records);
				for (const entry of receipts)
					check(same(readAck(db, entry.ack.seq), entry));
			}
			timely();
			cursor = tip;
			if (terminal(tip.head.state)) acquired = false;
			else if (arming || recovery || input[0].event.type === "SIMULATE")
				acquired = true;
			return clone(tip.head);
		} catch (error) {
			if (fence && !independent) {
				acquired = false;
				// A lost second sync may already have written the ACK. Do not let a
				// successor treat that ambiguous handoff as authority.
				fence.veto("UNCERTAIN", lastAt);
				await storage.sync();
			}
			throw error;
		}
	}
	async function arm(signal) {
		const first = policy.begin();
		check((await storage.getAlarm()) === null, "CONFLICT");
		signal?.throwIfAborted();
		check(!acquired && !head().seq, "CONFLICT");
		return commit([clone(first)], { arming: true });
	}
	async function append(event, payload = null) {
		const type = event.type;
		// Consume before serializing: even an unencodable receipt burns the proof.
		const finishSignal =
			type === "RECONCILED" && finish
				? finish.spend(event, payload)
				: undefined;
		check(
			!reserving(event) &&
				(!policy || type !== "SIMULATE") &&
				!["RECOVER", "WATCH", "ARM", "RESET"].includes(type),
		);
		if (!policy && type === "RECONCILED") {
			check(replayRoot && replayRoot === guard().root, "UNCERTAIN");
			replayRoot = null;
		}
		const input = clone({ event, payload });
		if (policy) check(input.event.type === type);
		return commit([input], { finishSignal });
	}
	async function veto(event) {
		check(isVeto(event));
		if (terminal(head().state)) return head();
		if (fence && !head().seq) {
			fence.veto(event.type === "STOP" ? "STOP" : "UNCERTAIN", event.now);
			await storage.sync();
			return head();
		}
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
	// Stream both passes for EARLY; keep the existing DAY copy interface intact.
	async function scan(signal, compare) {
		function live() {
			fence.active();
			if (signal) check(withinRelease(signal), "EXPIRED");
		}
		live();
		const result = await inspectEarlyJournal(
			db,
			allocation,
			policy.reduce,
			async () => {
				await storage.sync();
				live();
			},
			compare,
		);
		live();
		return result;
	}
	async function recover(at = now(), verify, signal) {
		policy?.assertVerifier(verify, "recover");
		const proof = early ? await scan(signal) : snapshot();
		const { head } = proof;
		check(
			owner && owner !== head.owner && head.seq > 0 && !terminal(head.state),
			"CONFLICT",
		);
		const waiting = fence?.waiting(head);
		async function checkAlarm() {
			if (!waiting) return;
			check((await storage.getAlarm()) === waiting.at, "UNCERTAIN");
			fence.waiting(head, waiting);
			check(now() < head.state.dueAt, "EXPIRED");
		}
		if (waiting) await checkAlarm();
		let verified = false;
		if (
			(early ? proof.ackSeq : proof.acks.length) === head.seq &&
			typeof verify === "function"
		) {
			try {
				verified =
					(await (early ? verify(proof, owner) : verify(proof))) === true;
			} catch {
				/* No economic proof: halt, never transfer authority. */
			}
		}
		if (waiting) await checkAlarm();
		sameHead(head, read().head);
		if (early) await scan(signal, proof);
		else inspectJournal(db, proof, allocation, policy?.reduce);
		return commit(
			[
				{
					event: { type: "RECOVER", owner, verified, now: Math.max(at, now()) },
					payload: null,
				},
			],
			{
				recovery: true,
				expected: head,
				waiting,
				finishSignal: early ? signal : undefined,
			},
		);
	}
	function snapshot() {
		return inspectJournal(db, null, allocation, policy?.reduce);
	}
	// Rescan every row, debit and ACK after the offline verifier has returned.
	// Never use a partial replay as permission to close a later revision.
	async function verifyReplay(verify, signal) {
		policy?.assertVerifier(verify, "verifyReplay");
		if (policy) check(!signal?.aborted, "UNCERTAIN");
		const copy = early ? await scan(signal) : snapshot();
		const rescan = (proof) =>
			inspectJournal(db, proof, allocation, policy?.reduce);
		if (finish && copy.head.state.status === "verifying") {
			check(signal && withinRelease(signal), "EXPIRED");
			if (early)
				return finish.verify(copy, signal, verify, (proof) =>
					scan(signal, proof),
				);
			return finish.verify(copy, signal, verify, (proof) => {
				rescan(proof);
				check(withinRelease(signal), "EXPIRED");
			});
		}
		check(!early, "INCOMPLETE");
		const result = await verify(copy);
		rescan(copy);
		if (policy) {
			check(!signal?.aborted, "UNCERTAIN");
			return result;
		}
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
		const { ack, seal } = readAck(db, seq);
		check(same(ack, receipt(row)), "UNCERTAIN");
		return { row, ack, seal };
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
		...(policy ? { arm, ownsGenesis: () => wroteGenesis } : {}),
		allocation,
		head,
		projection,
		guard,
		append,
		veto,
		...(early ? {} : { snapshot }),
		verifyReplay,
		confirmedRow,
		page,
		reserveGroup,
		renew,
		recover,
		history,
	};
}
