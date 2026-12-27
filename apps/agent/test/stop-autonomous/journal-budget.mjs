import { isDeepStrictEqual as same } from "node:util";
import {
	autonomousEgressWeight,
	autonomousPolicy,
	resolveAutonomousEgressBudget,
	STOP_DAY,
} from "@dodash/models";
import {
	check,
	digest,
	encode,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";

// Keep only potentially active debits in the head. All debits (including
// unanswered requests) are retained indefinitely in the immutable log.
export function tail(history, at) {
	return history.filter(
		(a) => (a.sentAt ?? a.slotAt + autonomousPolicy.sendMs) > at - 60000,
	);
}
export function effects(tip, row, allocation) {
	const { state, event, seq } = row;
	let history = tail(tip.history ?? [], event.now);
	let budgetRoot = tip.budgetRoot ?? tip.head.root;
	let debit = null;
	if (["RESERVED", "RESERVED_L2"].includes(state.code)) {
		const family = event.type === "RESERVE" ? "CANDLE" : "L2";
		const group = state.inFlight.filter((a) => a.family === family);
		const verdict = resolveAutonomousEgressBudget(
			history,
			group,
			allocation,
			event.now,
		);
		check(verdict === "RESERVED", verdict);
		check(allocation.leaseUntil >= state.leaseUntil, "BUDGET");
		const units = group.reduce((sum, a) => sum + autonomousEgressWeight(a), 0);
		const body = encode({ group, allocation, units });
		check(body.length <= 65536);
		budgetRoot = digest([budgetRoot, seq, row.root, body]);
		debit = { seq, body, stamp: budgetRoot };
		history = history.concat(group);
	} else if (["RESULT", "BOOK", "SOLD"].includes(state.code)) {
		const family = event.type === "RESULT" ? "CANDLE" : "L2";
		const attempt = tip.head.state.inFlight.find(
			(a) => a.family === family && a.productId === event.productId,
		);
		const index = history.findIndex((a) => same(a, attempt));
		check(index >= 0);
		history[index] = { ...attempt, sentAt: event.sentAt };
	}
	return { history, budgetRoot, debit };
}
export function verifyGroup(before, records, group, allocation, at) {
	const expected = records.flatMap(({ debit }) => {
		check(debit);
		return JSON.parse(debit.body).group;
	});
	const state = before.head.state;
	const slot = expected[0].slotAt;
	const candles =
		["waiting", "watching"].includes(state.status) &&
		state.revision < STOP_DAY.count &&
		state.closeAt + STOP_DAY.wakeDelayMs === slot;
	check(
		candles === expected.some((a) => a.family === "CANDLE") &&
			(state.nextAt === slot) === expected.some((a) => a.family === "L2"),
	);
	check(
		group.length === expected.length &&
			group.every((a) => expected.some((b) => same(a, b))),
	);
	const verdict = resolveAutonomousEgressBudget(
		before.history ?? [],
		group,
		allocation,
		at,
	);
	check(verdict === "RESERVED", verdict);
}
export function verifyDebit(db, debit) {
	if (!debit) return;
	const saved = db.one(
		"SELECT body,stamp,instr(body,char(0)) OR instr(stamp,char(0)) AS truncated FROM aj_budget WHERE seq=?",
		debit.seq,
	);
	check(saved?.body === debit.body && saved.stamp === debit.stamp);
}
