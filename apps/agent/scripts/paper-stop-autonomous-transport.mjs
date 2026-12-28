import {
	planAutonomousEarly,
	resolveAutonomousEgressBudget,
	STOP_DAY,
	snapshotAutonomousAllocation,
} from "@dodash/models";
import { createAutonomousMarket } from "./paper-stop-autonomous-market.mjs";

// Release adapter only. The durable owner supplies the attested allocation and
// rechecks the same budget in the transaction that appends the entire vector.
export function createAutonomousTransport({
	startAt,
	request,
	collector,
	now,
	reserve,
	check,
	history = [],
	allocation,
	otherConnections = 0,
	deliver,
	halt,
}) {
	const envelope = snapshotAutonomousAllocation(allocation);
	const early =
		envelope && Object.hasOwn(envelope, "qualifiedAt")
			? planAutonomousEarly(envelope.qualifiedAt, [])
			: null;
	if (
		(early === null
			? startAt !== STOP_DAY.startAt
			: early === "BLOCKED" ||
				collector !== undefined ||
				early.startAt !== startAt ||
				early.leaseUntil !== envelope.leaseUntil) ||
		![reserve, check, deliver, halt, now].every(
			(f) => typeof f === "function",
		) ||
		!Array.isArray(history)
	)
		throw Error("INVALID_CONFIG");
	const pending = new Set();
	const debits = structuredClone(history);
	let mutationFailed = false,
		terminal = null,
		writes = Promise.resolve(),
		persistenceFailed = false,
		lastAt = 0;
	function clock() {
		const t = now();
		if (!Number.isSafeInteger(t) || t < lastAt) throw Error("INVALID_TIME");
		lastAt = t;
		return t;
	}
	const market = createAutonomousMarket({
		startAt,
		request,
		collector,
		// Only collectors need the reader to bind a second copy of this route.
		allocation: collector ? envelope : undefined,
		now: clock,
		history: debits,
		otherConnections,
		prioritizeBooks: true,
		reserve(group) {
			const t = clock();
			const decision = resolveAutonomousEgressBudget(
				debits,
				group,
				envelope,
				t,
			);
			if (decision !== "RESERVED") throw Error(decision);
			// Retain every uncertain debit, even if the owner subsequently loses its ACK.
			while (debits.length && debits[0].slotAt + 500 <= t - 60000)
				debits.shift();
			debits.push(...group);
			return reserve(group);
		},
		check(attempt) {
			if (check(attempt) !== true) return false;
			if (clock() >= envelope.leaseUntil) throw Error("EXPIRED");
			return !terminal;
		},
	});
	function close(code = "STOP") {
		if (terminal) return;
		terminal = code;
		market.close(code);
		// Veto departures immediately. Persist the terminal after already-received
		// mutations, without waiting for any other response or candidate.
		writes = writes
			.then(() => halt(code))
			.catch(() => {
				persistenceFailed = true;
			});
	}
	function accept(attempt, result) {
		if (terminal) return;
		const index = debits.findIndex(
			(a) =>
				a.slotAt === attempt.slotAt &&
				a.family === attempt.family &&
				a.productId === attempt.productId,
		);
		if (index >= 0) debits[index] = { ...attempt, sentAt: result.sentAt };
		writes = writes
			.then(() => {
				if (!mutationFailed) return deliver(attempt, result);
			})
			.catch(() => {
				mutationFailed = true;
				close("UNCERTAIN");
			});
	}
	function dispatch(entries) {
		if (terminal) return;
		try {
			const group = entries.map((a) => Object.freeze({ ...a }));
			const replies = market.dispatch(group);
			for (const [i, p] of replies.entries()) {
				const task = p
					.then(
						(result) => accept(group[i], result),
						(e) => close(e.message),
					)
					.finally(() => pending.delete(task));
				pending.add(task);
			}
		} catch (e) {
			close(
				[
					"INVALID_SOURCE",
					"INVALID_JOURNAL",
					"BUDGET",
					"INVALID_TIME",
				].includes(e?.message)
					? e.message
					: "INVALID_JOURNAL",
			);
		}
	}
	async function drain() {
		for (;;) {
			await Promise.all([...pending]);
			const tail = writes;
			await tail;
			if (tail === writes && !pending.size) break;
		}
		if (persistenceFailed) throw Error("UNCERTAIN");
	}
	return { dispatch, close, drain, reason: () => terminal };
}
