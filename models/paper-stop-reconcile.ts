import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import {
	initialStopInterlock,
	resolveStopInterlock,
} from "./paper-stop-interlock.js";
import { interlockTrialEvents } from "./paper-stop-interlock-cloud.js";
import type {
	StopReconciliationBroker as Broker,
	StopReconciliationEvent as Event,
	StopReconciliationSol as Sol,
	StopReconciliationState as State,
} from "./paper-stop-reconcile.types.js";
import {
	STOP_RESTORE_SNAPSHOTS,
	STOP_RESTORE_SOL,
} from "./paper-stop-restore.js";

export const STOP_RECONCILED_HASH =
	"8eb1fc65240bf5303ac627a8b7a6639f8a3b53b1d918396dd58079e8d3ff40b4";
export const STOP_RESUMED_HASH = Object.freeze({
	control: "2697147fc22cdc768b7de9a48a966a0719fd969f70e2226df97ce6939e7c7fc2",
	crossing: "bc4e4da725ceeaef8cee094818f57c1d81ae6d1512b900c62b5f24a0266e6437",
});
const { products, intervalMs } = ABC_CONTINUOUS;
const close12 = STOP_RESTORE_SOL.enteredAt;
// Projections des deux instantanés originaux vérifiés par la coquille, avant substitution.
const source: Sol = {
	cash: 9139.327777462458,
	positionQuantity: STOP_RESTORE_SOL.quantity,
	averagePrice: 166.0322265625,
	realizedPnl: 0,
	fees: 0.08605861639211491,
	lastTradeAt: close12,
	lastDailyPnl: -1.7059855131847144,
	openingEquity: 10000,
	mark: 165.703125,
};
const reference: Sol = {
	cash: 9985.062553163229,
	positionQuantity: 0,
	averagePrice: 0,
	realizedPnl: -14.937446836771642,
	fees: 0.5938041291202135,
	lastTradeAt: close12 + intervalMs + 1,
	lastDailyPnl: -14.937446836771414,
	openingEquity: 10000,
	mark: 163.28125,
};
const money = new Set([
	"cash",
	"realizedPnl",
	"fee",
	"fees",
	"openingEquity",
	"lastDailyPnl",
	"equity",
]);
function matches(
	actual: unknown,
	expected: unknown,
	tolerateUsd = false,
): boolean {
	if (Object.is(actual, expected)) return true;
	if (
		!actual ||
		!expected ||
		typeof actual !== "object" ||
		typeof expected !== "object" ||
		Array.isArray(actual) ||
		Array.isArray(expected)
	)
		return false;
	const entries = Object.entries(expected);
	return (
		Reflect.ownKeys(actual).length === entries.length &&
		entries.every(([key, value]) => {
			if (!Object.hasOwn(actual, key)) return false;
			const field = Reflect.get(actual, key);
			if (tolerateUsd && money.has(key))
				return (
					typeof field === "number" &&
					Number.isFinite(field) &&
					Math.abs(value - field) <= 1e-9
				);
			return matches(field, value, tolerateUsd);
		})
	);
}
export function initialStopReconciliation(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		id: null,
		revision: 0,
		settledHash: null,
		snapshotHash: null,
		exit: null,
		sol: null,
		proof: null,
	});
}
function fail(s: State, code: State["code"]): State {
	return Object.freeze({ ...s, status: "failed", code });
}
function reconcile(s: State, e: Extract<Event, { type: "RECONCILE" }>): State {
	if (s.status === "settled")
		return Object.freeze({
			...s,
			code: matches(e, s.proof) ? "DUPLICATE" : "CONFLICT",
		});
	const { id, hash12, hash13, settledHash, sol12, sol13, broker } = e;
	if (
		(id !== "crossing" && id !== "control") ||
		hash12 !== STOP_RESTORE_SNAPSHOTS[12].snapshotHash ||
		hash13 !== STOP_RESTORE_SNAPSHOTS[13].snapshotHash ||
		settledHash !== (id === "crossing" ? STOP_RECONCILED_HASH : hash13) ||
		!matches(sol12, source, true) ||
		!matches(sol13, reference, true)
	)
		return fail(s, "INVALID_SNAPSHOT");
	const projection = interlockTrialEvents(id).reduce(
		resolveStopInterlock,
		initialStopInterlock(),
	);
	const { exit } = projection;
	if (
		projection.status !== (id === "crossing" ? "closed" : "flat") ||
		!matches(e.exit, exit)
	)
		return fail(s, "INVALID_EXIT");
	let sol: Sol = sol13;
	if (exit) {
		// Le coût moyen contient déjà les frais d'entrée. Ne jamais partir du règlement témoin 13.
		const { quantity, vwap: price, receivedAt: lastTradeAt } = exit;
		const gross = quantity * price,
			fee = gross * 0.0006,
			cash = sol12.cash + gross - fee;
		const expected: Broker = {
			side: "SELL",
			quantity,
			price,
			fee,
			cash,
			realizedPnl:
				sol12.realizedPnl + (price - sol12.averagePrice) * quantity - fee,
			fees: sol12.fees + fee,
			lastTradeAt,
			lastDailyPnl: cash - sol12.openingEquity,
			equity: cash,
		};
		if (!broker || !matches(broker, expected, true))
			return fail(s, "INVALID_SETTLEMENT");
		sol = {
			...sol13,
			cash: broker.cash,
			realizedPnl: broker.realizedPnl,
			fees: broker.fees,
			lastDailyPnl: broker.lastDailyPnl,
			lastTradeAt,
			openingEquity: sol12.openingEquity,
		};
	} else if (broker !== null) return fail(s, "INVALID_SETTLEMENT");
	const proof = Object.freeze({
		type: "RECONCILE",
		id,
		hash12,
		hash13,
		exit,
		sol12: Object.freeze({ ...sol12 }),
		sol13: Object.freeze({ ...sol13 }),
		broker: broker && Object.freeze({ ...broker }),
		settledHash,
	} as const);
	if (!matches(e, proof)) return fail(s, "INVALID_SETTLEMENT");
	return Object.freeze({
		...s,
		status: "settled",
		code: "SETTLED",
		id,
		revision: 13,
		settledHash,
		exit,
		sol: Object.freeze({ ...sol }),
		proof,
	});
}
function resume(s: State, e: Extract<Event, { type: "RESUME" }>): State {
	if (s.status !== "settled" || !s.proof) return fail(s, "INVALID_SEQUENCE");
	if (
		e.id !== s.id ||
		e.parent !== s.settledHash ||
		e.revision !== 14 ||
		e.closeAt !== close12 + 2 * intervalMs ||
		!Array.isArray(e.products) ||
		e.products.length !== products.length ||
		!products.every((id, i) => e.products[i] === id) ||
		e.snapshotHash !== STOP_RESUMED_HASH[e.id]
	)
		return fail(s, "INVALID_RESUME");
	const verified = reconcile(initialStopReconciliation(), s.proof);
	if (
		verified.status !== "settled" ||
		!matches({ ...s, code: "SETTLED" }, verified)
	)
		return fail(s, "INVALID_SETTLEMENT");
	return Object.freeze({
		...verified,
		status: "ended",
		code: "ENDED",
		revision: 14,
		snapshotHash: e.snapshotHash,
	});
}
export function resolveStopReconciliation(state: State, event: Event): State {
	if (state.status !== "idle" && state.status !== "settled") return state;
	switch (event.type) {
		case "RECONCILE":
			return reconcile(state, event);
		case "RESUME":
			return resume(state, event);
		case "HALT":
			return Object.freeze({ ...state, status: "halted", code: "HALTED" });
		case "FAIL":
			return fail(state, "FAIL");
		default:
			return fail(state, "INVALID_SEQUENCE");
	}
}
