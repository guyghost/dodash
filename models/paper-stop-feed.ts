import {
	initialPaperStopCloud,
	nextPaperStopCloudSlot,
	resolvePaperStopCloud,
} from "./paper-stop-cloud.js";
import { STOP_DELIVERY } from "./paper-stop-delivery.js";
import type {
	PaperStopFeedEvent as Event,
	PaperStopFeedState as State,
} from "./paper-stop-feed.types.js";

export type * from "./paper-stop-feed.types.js";

const { firstDelivery, count, firstClose, intervalMs, publicationDelayMs } =
	STOP_DELIVERY;
const closeAt = (revision: number) => firstClose + (revision - 1) * intervalMs;
const fail = (state: State, code: State["code"]): State =>
	Object.freeze({ ...state, status: "failed", code });

export function initialPaperStopFeed(productId: string): State {
	const cloud = initialPaperStopCloud(`LOCAL-STOP-${productId}`, productId);
	return Object.freeze({
		productId,
		status: cloud.status === "failed" ? "failed" : "idle",
		code: cloud.code,
		seq: 0,
		cloud,
	});
}

// À égalité, la prochaine publication précède toute lecture sous l'ancien stop.
export function nextPaperStopFeedSlot(state: State): number | null {
	if (state.status !== "ready" || state.cloud.relay.revision >= count)
		return null;
	const slot = nextPaperStopCloudSlot(state.cloud);
	return slot !== null && slot < state.cloud.relay.publishedAt! + intervalMs
		? slot
		: null;
}

export function resolvePaperStopFeed(state: State, event: Event): State {
	if (state.status === "ended") return state;
	if (state.status === "failed" || state.status === "halted")
		return event.type === "RESET"
			? Object.freeze({ ...state, status: "idle", code: "RESET" })
			: state;
	if (event.type === "FAIL") return fail(state, "FAILED");
	if (event.type === "RESET") return fail(state, "INVALID_SEQUENCE");
	if (event.type === "START") {
		if (state.status !== "idle") return fail(state, "INVALID_SEQUENCE");
		if (state.code === "RESET") return fail(state, "SESSION_USED");
		return Object.freeze({ ...state, status: "ready", code: "STARTED" });
	}
	if (state.status === "idle") return fail(state, "INVALID_SEQUENCE");
	const { relay } = state.cloud;
	if (event.type === "END")
		return state.status === "ready" && relay.revision === count
			? Object.freeze({ ...state, status: "ended", code: "ENDED" })
			: fail(state, "INVALID_SEQUENCE");
	if (event.type === "PUBLISH") {
		if (state.status !== "ready") return fail(state, "INVALID_SEQUENCE");
		const expected = relay.revision === 0 ? firstDelivery : relay.revision + 1;
		if (event.revision !== expected || expected > count)
			return fail(state, "INVALID_REVISION");
		if (
			event.closeAt !== closeAt(expected) ||
			event.publishedAt !== event.closeAt + publicationDelayMs
		)
			return fail(state, "INVALID_TIME");
	}
	if (event.type === "RESERVE" || event.type === "MISS") {
		if (event.slotAt !== nextPaperStopFeedSlot(state))
			return fail(state, "INVALID_SLOT");
		if (event.type === "RESERVE" && state.cloud.attempts >= 60)
			return fail(state, "INVALID_BUDGET");
	}
	if (relay.publishedAt !== null) {
		const boundary = relay.publishedAt + intervalMs;
		if (
			(event.type === "BOOK" &&
				(!Number.isSafeInteger(event.receivedAt) ||
					event.receivedAt >= boundary)) ||
			(event.type === "RECOVER" &&
				state.status === "ready" &&
				(!Number.isSafeInteger(event.now) || event.now >= boundary))
		)
			return fail(state, "INVALID_TIME");
	}
	const cloud = resolvePaperStopCloud(state.cloud, event);
	if (cloud.status === "failed") return fail(state, cloud.code);
	const status =
		cloud.status === "watching" || cloud.status === "flat"
			? "ready"
			: cloud.status;
	return Object.freeze({
		productId: state.productId,
		status,
		code: cloud.code,
		seq: state.seq + 1,
		cloud,
	});
}
