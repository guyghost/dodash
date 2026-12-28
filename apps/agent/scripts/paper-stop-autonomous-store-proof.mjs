import { createHash } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import {
	initialPaperStopAutonomous,
	resolvePaperStopAutonomous,
} from "@dodash/models";

export function check(value, code = "INVALID_JOURNAL") {
	if (!value) throw Error(code);
}
export function encode(value) {
	const text = JSON.stringify(value);
	check(text !== undefined && same(value, JSON.parse(text)));
	return text;
}
export function decode(text) {
	const value = JSON.parse(text);
	check(JSON.stringify(value) === text);
	return value;
}
export const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const terminal = (s) => ["ended", "failed", "halted"].includes(s.status);
export const veto = (e) =>
	["STOP", "RATE_LIMIT", "HALT", "FAIL"].includes(e.type);
export function genesis() {
	const state = initialPaperStopAutonomous();
	return { seq: 0, root: digest(["P2.1z-v1", state]), owner: "", state };
}
export function nextHead(before, event, state, payload) {
	return advanceHead(before, event, state, payload, null);
}
function advanceHead(before, event, state, payload, binding, early = false) {
	check(!terminal(before.state) && Number.isSafeInteger(event.now));
	check(event.type !== "RESET");
	if (early) {
		const simulated = binding.event.type === "SIMULATE";
		const manifest = simulated ? binding.event : binding.event.manifest;
		check(
			state.mode === "EARLY" &&
				state.simulated === simulated &&
				state.run === manifest.run &&
				state.hash === manifest.hash &&
				state.startAt === manifest.startAt,
		);
		if (!before.seq)
			check(
				state.code === (simulated ? "SIMULATED" : "ARMED") &&
					same(event, binding.event) &&
					same(payload, binding.payload) &&
					digest([event, payload]) === digest([binding.event, binding.payload]),
			);
		else
			check(
				before.state.mode === "EARLY" &&
					before.state.simulated === simulated &&
					!["ARM", "SIMULATE"].includes(event.type),
			);
	} else if (binding) {
		check(state.mode === "DAY");
		check(event.type !== "SIMULATE" && state.simulated === false);
		if (before.seq === 0) {
			check(
				event.type === "ARM" &&
					state.code === "ARMED" &&
					state.mode === "DAY" &&
					same(event, binding.event) &&
					same(payload, binding.payload) &&
					digest([event, payload]) === digest([binding.event, binding.payload]),
			);
		} else check(before.state.simulated === false && event.type !== "ARM");
	} else {
		// A legacy adapter never accepts a signed or EARLY origin.
		check(state.mode !== "EARLY");
		check(event.type !== "ARM");
		check(
			before.seq > 0
				? before.state.simulated === true && event.type !== "SIMULATE"
				: event.type === "SIMULATE",
		);
	}
	if (
		Object.hasOwn(event, "owner") &&
		!["SIMULATE", "RECOVER"].includes(event.type)
	)
		check(event.owner === before.owner);
	const expected = resolvePaperStopAutonomous(before.state, event);
	check(expected !== before.state && same(expected, state));
	// The event hash binds the supplied artifact, not a second claimed digest.
	if (payload !== null) {
		if (state.code === "SIMULATED") check(digest(payload) === event.hash);
		if (state.code === "READY")
			check(payload.step && digest(payload.step) === event.hash);
		if (state.code === "PUBLISHED")
			check(payload.book && digest(payload.book) === event.hash);
		if (state.code === "BOOK") check(payload.fill === null);
	}
	const seq = before.seq + 1,
		root = digest([before.root, seq, event, state, payload]);
	return {
		seq,
		root,
		owner: terminal(state) ? "" : (state.owner ?? ""),
		state,
	};
}
// Derive the uniqueness ledgers from model-accepted effects only. A change of
// owner/generation cannot buy a second request for the same absolute slot.
export function ledger(before, { seq, state }, event, payload) {
	const attempts = [],
		sales = [],
		owners = [];
	if (["ARMED", "SIMULATED", "RECOVERED"].includes(state.code))
		owners.push([state.owner, seq]);
	if (state.code === "RESERVED" || state.code === "RESERVED_L2") {
		const family = event.type === "RESERVE" ? "CANDLE" : "L2";
		for (const a of state.inFlight) {
			if (a.family !== family || before.state.inFlight.some((p) => same(p, a)))
				continue;
			attempts.push([
				state.run,
				a.family,
				a.productId,
				a.slotAt,
				a.generation,
				seq,
			]);
		}
		check(attempts.length > 0);
	}
	if (state.code === "SOLD") {
		const position = before.state.positions[event.productId];
		check(
			event.type === "BOOK" &&
				position &&
				payload?.fill &&
				digest(payload.fill) === event.fillHash,
		);
		if (event.bookHash !== undefined)
			check(payload.book && digest(payload.book) === event.bookHash);
		sales.push([
			state.run,
			event.productId,
			position.enteredAt,
			seq,
			event.fillHash,
		]);
	}
	if (state.code === "ARMED")
		return { attempts, sales, owners, challenges: [[payload.challenge, seq]] };
	return { attempts, sales, owners };
}
export function confirm(tip, ack) {
	const { head, ackSeq, ackRoot, time } = tip;
	check(
		!terminal(head.state) &&
			ackSeq + 1 === head.seq &&
			ack.seq === head.seq &&
			ack.root === head.root,
	);
	check(
		Number.isSafeInteger(ack.time) &&
			ack.time === head.state.lastAt &&
			ack.time >= time,
	);
	return {
		head,
		ackSeq: ack.seq,
		ackRoot: digest([ackRoot, ack.seq, ack.root, ack.time]),
		time: ack.time,
	};
}
export function initialTip() {
	const head = genesis();
	return { head, ackSeq: 0, ackRoot: head.root, time: 0 };
}
export function transition(tip, event, state, payload, grouped = false) {
	return advance(tip, event, state, payload, grouped, null);
}
// Pure proof only: the signed owner authenticates and pins its own reference.
export function signedDayTransition(binding, tip, event, state, payload) {
	check(binding?.event?.type === "ARM");
	return advance(tip, event, state, payload, true, binding);
}
export function earlyTransition(binding, tip, event, state, payload) {
	check(["ARM", "SIMULATE"].includes(binding?.event?.type));
	return advance(tip, event, state, payload, true, binding, true);
}
function advance(tip, event, state, payload, grouped, binding, early = false) {
	const { head, ackSeq, time } = tip;
	if (!veto(event)) {
		check(
			head.seq === ackSeq ||
				(grouped &&
					head.seq === ackSeq + 1 &&
					head.state.lastAt === event.now &&
					((head.state.code === "RESERVED" && event.type === "RESERVE_L2") ||
						(head.state.code === "RESERVED_L2" && event.type === "RESERVE"))) ||
				(event.type === "RECOVER" && event.verified === false),
			"UNCERTAIN",
		);
		check(event.now >= time);
	}
	const next = advanceHead(head, event, state, payload, binding, early);
	// The two economic verifiers must independently attest the exact same
	// confirmed FINISH. A sealed intermediate checkpoint is not a verdict.
	if (state.code === "COMPLETE") {
		const proof = {
			seq: head.seq,
			head: head.root,
			bookHash: head.state.bookHash,
			ackAt: time,
		};
		check(
			event.type === "RECONCILED" &&
				same(payload, {
					early: proof,
					cold: proof,
					ackRoot: tip.ackRoot,
					closed: true,
				}),
		);
	}
	if (state.code === "RENEWED") {
		check(
			event.type === "RENEW" &&
				typeof payload?.archiveHash === "string" &&
				/^[a-f0-9]{64}$/.test(payload.archiveHash),
		);
		check(
			same(payload, {
				seq: head.seq,
				root: head.root,
				bookHash: head.state.bookHash,
				archiveHash: payload.archiveHash,
			}),
		);
	}
	return {
		tip: { ...tip, head: next },
		entries: ledger(head, next, event, payload),
	};
}

/** Validate an exported copy without a live connection. No authorization is
 * derived from an ACK-less row, including a valid but interrupted final row. */
export function validateAutonomousSnapshot(snapshot) {
	return validateEconomicHistory(snapshot, transition);
}
export function validateEconomicHistory(snapshot, reduce) {
	try {
		const { rows, head, acks, ackRoot } = snapshot;
		check(
			same(Object.keys(snapshot).sort(), ["ackRoot", "acks", "head", "rows"]),
		);
		check(Array.isArray(rows) && Array.isArray(acks));
		let tip = initialTip();
		const seen = new Set();
		for (const row of rows) {
			const { event, state, payload } = row;
			if (state.code === "RENEWED")
				check(
					payload.archiveHash ===
						digest({
							head: tip.head,
							rows: rows.slice(0, tip.head.seq),
							acks: acks.slice(0, tip.ackSeq),
							ackRoot: tip.ackRoot,
						}),
				);
			const next = reduce(tip, event, state, payload, true);
			check(same(state, next.tip.head.state));
			tip = next.tip;
			check(
				same(row, {
					seq: tip.head.seq,
					root: tip.head.root,
					event,
					state,
					payload,
				}),
			);
			for (const [name, items] of Object.entries(next.entries))
				for (const item of items) {
					const key = JSON.stringify([
						name,
						...item.slice(
							0,
							name === "attempts" ? 4 : name === "sales" ? 3 : 1,
						),
					]);
					check(!seen.has(key));
					seen.add(key);
				}
			const ack = acks[tip.ackSeq];
			if (ack) {
				check(same(ack, { seq: row.seq, root: row.root, time: ack.time }));
				// Preserve adapter-specific rolling debits when advancing the ACK chain.
				tip = { ...tip, ...confirm(tip, ack) };
			}
		}
		check(
			acks.length === tip.ackSeq &&
				ackRoot === tip.ackRoot &&
				same(tip.head, head),
		);
		return true;
	} catch {
		throw Error("INVALID_JOURNAL");
	}
}
