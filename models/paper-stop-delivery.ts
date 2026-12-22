import { ABC_PROTOCOL } from "./paper-abc-holdout.js";
import type {
	PaperStopDeliveryEvent as Event,
	PaperStopDeliveryState as State,
} from "./paper-stop-delivery.types.js";

export type * from "./paper-stop-delivery.types.js";

const { intervalMs, products } = ABC_PROTOCOL;
// P2.0v : dix bougies neutres avant le pas de cassure (révision 11).
const firstClose = Date.UTC(2027, 1, 2) - 9 * intervalMs;
export const STOP_DELIVERY = Object.freeze({
	sessionId: "LOCAL-STOP-DELIVERY",
	arm: "C",
	configHash: ABC_PROTOCOL.arms.C.configHash,
	firstClose,
	intervalMs,
	products,
	firstDelivery: 10,
	count: 13,
	publicationDelayMs: 90000,
});
const { firstDelivery, count } = STOP_DELIVERY;
const digest = (value: string) =>
	typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const fail = (state: State, code: State["code"]): State =>
	Object.freeze({ ...state, status: "failed", code });
export function initialPaperStopDelivery(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		revision: 0,
		head: null,
		confirmed: 0,
		batches: Object.freeze([]),
	});
}
function commit(
	state: State,
	event: Extract<Event, { type: "COMMIT" }>,
): State {
	const { revision, head, previous, closeAt, projections } = event;
	if (
		state.status !== "ready" ||
		revision !== state.revision + 1 ||
		revision > count
	)
		return fail(state, "INVALID_SEQUENCE");
	if (closeAt !== firstClose + (revision - 1) * intervalMs)
		return fail(state, "INVALID_GRID");
	if (previous !== state.head || !digest(head) || head === previous)
		return fail(state, "INVALID_CHAIN");
	const pending = revision >= firstDelivery;
	if (
		!Array.isArray(projections) ||
		projections.length !== (pending ? products.length : 0)
	)
		return fail(state, "INVALID_PROJECTIONS");
	if (!pending)
		return Object.freeze({ ...state, revision, head, code: "COMMITTED" });
	const seq = revision - firstDelivery + 1;
	if (
		!products.every((id, i) => {
			const p = projections[i];
			return p?.productId === id && p.seq === seq && digest(p.digest);
		})
	)
		return fail(state, "INVALID_PROJECTIONS");
	const batch = Object.freeze(
		projections.map(({ productId, digest }) =>
			Object.freeze({ productId, digest, seq }),
		),
	);
	return Object.freeze({
		...state,
		status: "pending",
		code: "PENDING",
		revision,
		head,
		confirmed: 0,
		batches: Object.freeze([...state.batches, batch]),
	});
}
function acknowledge(
	state: State,
	event: Extract<Event, { type: "ACK" }>,
): State {
	const { revision, productId, digest, seq } = event;
	if (!Number.isSafeInteger(revision)) return fail(state, "INVALID_ACK");
	const index = products.indexOf(productId);
	const expected = state.batches[revision - firstDelivery]?.[index];
	if (!expected || expected.seq !== seq || expected.digest !== digest)
		return fail(state, "INVALID_ACK");
	if (revision < state.revision || index < state.confirmed) return state;
	if (state.status !== "pending" || index !== state.confirmed)
		return fail(state, "INVALID_ACK");
	const confirmed = index + 1;
	if (confirmed < products.length)
		return Object.freeze({ ...state, confirmed, code: "ACKNOWLEDGED" });
	return revision === count
		? Object.freeze({ ...state, confirmed, status: "ended", code: "ENDED" })
		: Object.freeze({
				...state,
				confirmed,
				status: "ready",
				code: "DELIVERED",
			});
}
export function resolvePaperStopDelivery(state: State, event: Event): State {
	if (state.status === "failed" || state.status === "halted")
		return event.type === "RESET"
			? Object.freeze({ ...state, status: "idle", code: "RESET" })
			: state;
	if (event.type === "ACK") return acknowledge(state, event);
	if (state.status === "ended") return state;
	if (event.type === "STOP")
		return Object.freeze({ ...state, status: "halted", code: "STOPPED" });
	if (event.type === "FAIL") return fail(state, "FAILED");
	if (event.type === "COMMIT") return commit(state, event);
	if (event.type !== "START" || state.status !== "idle")
		return fail(state, "INVALID_SEQUENCE");
	if (state.code === "RESET") return fail(state, "SESSION_USED");
	if (event.firstClose !== firstClose) return fail(state, "INVALID_GRID");
	return Object.freeze({ ...state, status: "ready", code: "STARTED" });
}
