import type {
	StopMarketClockEvent as Event,
	StopMarketClockState as State,
} from "./paper-stop-market-clock.types.js";
import {
	initialStopMarketRelay,
	resolveStopMarketRelay,
} from "./paper-stop-market-relay.js";
import type { StopMarketRelayEvent as RelayEvent } from "./paper-stop-market-relay.types.js";

const T = Date.UTC(2026, 11, 26, 12),
	origin = T + 73205,
	first = T + 75000,
	last = T + 670000,
	cadence = 5000,
	count = (last - first) / cadence + 1;
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
const none = { action: "NONE", dueAt: null } as const;
export function initialStopMarketClock(): State {
	return Object.freeze({
		...none,
		status: "idle",
		code: "IDLE",
		relay: initialStopMarketRelay(),
		lastAt: 0,
		lastCivil: 0,
		launchedAt: null,
		delivery: null,
		observations: 0,
		publications: 0,
		saleAt: null,
	});
}
function change(
	s: State,
	code: State["code"],
	patch: Partial<State> = {},
): State {
	return Object.freeze({ ...s, ...none, ...patch, code });
}
type Failure = Extract<Event, { type: "FAIL" }>["code"];
function fail(s: State, code: Failure = "INVALID_SEQUENCE") {
	return change(s, code, {
		status: code === "UNCERTAIN" || code === "INCOMPLETE" ? "halted" : "failed",
	});
}
function stopped(s: State) {
	return change(s, "STOP", { status: "halted" });
}
function arm(s: State, e: Extract<Event, { type: "ARM" }>) {
	const { event, now } = e;
	if (s.status !== "idle" || event.type !== "START") return fail(s);
	if (event.now !== origin || now < origin || now >= first)
		return fail(s, "INVALID_TIME");
	if (event.sessionId !== "clock-WALL" && event.sessionId !== "clock-INJECTED")
		return fail(s, "INVALID_TRACE");
	const relay = resolveStopMarketRelay(s.relay, event);
	if (
		relay.status !== "watching" ||
		!relay.observer?.position ||
		relay.nextAt !== first
	)
		return fail({ ...s, relay }, "INVALID_STEP");
	return change(s, "ARMED", {
		relay,
		status: "running",
		action: "WAIT",
		dueAt: first,
	});
}
function wake(s: State) {
	const { relay: r, lastAt: now } = s;
	if (s.status === "verifying") return change(s, "AWAKE", { action: "VERIFY" });
	if (r.inFlight || (r.status === "computing" && s.launchedAt === null))
		return fail(s);
	const begin = r.closeAt + 360000,
		expiry = r.closeAt + 410000,
		slot = r.nextAt;
	if (r.status === "watching" && now >= begin) {
		if (now > begin + 500) return fail(s, "EXPIRED");
		if (slot === null || slot < begin) return fail(s, "INCOMPLETE");
		return change(s, "AWAKE", { action: "BEGIN" });
	}
	if (slot !== null && now > slot + 500) return fail(s, "INCOMPLETE");
	if (r.status === "computing" && s.delivery)
		return change(s, "AWAKE", { action: "RESULT" });
	// Une égalité non réservée revient au nouveau livre, contrairement à un créneau déjà passé.
	if (r.status === "ready" && (slot === null || slot >= now))
		return change(s, "AWAKE", { action: "PUBLISH" });
	if (slot !== null && slot <= now)
		return change(s, "AWAKE", { action: "RESERVE" });
	return change(s, "AWAKE", {
		action: "WAIT",
		dueAt: Math.min(slot ?? expiry, r.status === "watching" ? begin : expiry),
	});
}
function deliver(s: State, e: Extract<Event, { type: "DELIVER" }>) {
	const { launchedAt, workerAt, startedAt, finishedAt, deliveredAt } = e;
	if (
		s.relay.status !== "computing" ||
		s.relay.inFlight ||
		s.delivery ||
		s.launchedAt === null
	)
		return fail(s);
	const times = [
		launchedAt,
		workerAt,
		startedAt,
		finishedAt,
		deliveredAt,
		e.now,
	];
	// La livraison IPC peut être antérieure au dernier commit sérialisé d'une lecture.
	if (
		launchedAt !== s.launchedAt ||
		times.some((n, i) => !time(n) || (i > 0 && n < times[i - 1]!))
	)
		return fail(s, "INVALID_TRACE");
	if (
		s.relay.revision === 13 &&
		(startedAt - workerAt < 12000 ||
			s.saleAt === null ||
			s.saleAt >= deliveredAt)
	)
		return fail(s, "INVALID_TRACE");
	return change(s, "DELIVERED", {
		delivery: Object.freeze({
			launchedAt,
			workerAt,
			startedAt,
			finishedAt,
			deliveredAt,
		}),
	});
}
function book(
	s: State,
	previous: State,
	e: Extract<RelayEvent, { type: "BOOK" }>,
) {
	if (e.sentAt < previous.lastAt || e.receivedAt > e.now)
		return fail(s, "INVALID_TIME");
	// La trame locale est produite au départ, sans ancienneté synthétique.
	if (s.relay.observer?.lastBookAt !== e.sentAt)
		return fail(s, "INVALID_TRACE");
	if (e.slotAt !== first + s.observations * cadence || s.observations >= count)
		return fail(s, "INVALID_TRACE");
	const sold = s.relay.code === "SOLD",
		contact = s.relay.observer?.contact;
	if (
		sold !== (e.slotAt === last) ||
		(sold &&
			(!contact ||
				contact.vwap === null ||
				contact.vwap >= contact.bid ||
				e.revision !== 13 ||
				s.saleAt !== null ||
				s.launchedAt === null))
	)
		return fail(s, "INVALID_TRACE");
	return change(s, "COMMITTED", {
		observations: s.observations + 1,
		saleAt: sold ? e.receivedAt : s.saleAt,
	});
}
function publish(s: State, previous: State, at: number) {
	const slot = previous.relay.nextAt;
	if (!s.delivery || s.relay.revision !== s.publications + 13)
		return fail(s, "INVALID_TRACE");
	// Un commit qui franchit un autre créneau rend son attribution ambiguë.
	if (
		slot !== null &&
		(slot < at || s.lastAt >= (slot === at ? slot + cadence : slot))
	)
		return fail(s, "INVALID_TRACE");
	if (s.relay.revision === 13) {
		if (
			s.relay.status !== "watching" ||
			s.relay.nextAt === null ||
			s.relay.fill ||
			s.relay.rejected
		)
			return fail(s, "INVALID_TRACE");
		return change(s, "COMMITTED", {
			publications: 1,
			delivery: null,
			launchedAt: null,
		});
	}
	if (
		s.relay.status !== "verifying" ||
		!s.relay.rejected ||
		s.relay.nextAt !== null ||
		s.observations !== count ||
		s.saleAt === null ||
		s.saleAt !== s.relay.fill?.lastTradeAt ||
		s.saleAt >= s.delivery.deliveredAt
	)
		return fail(s, "INVALID_TRACE");
	return change(s, "COMMITTED", {
		status: "verifying",
		publications: 2,
		action: "VERIFY",
	});
}
function verified(s: State) {
	if (s.relay.status !== "ended" || s.relay.code !== "MATCH")
		return fail(s, "MISMATCH");
	if (
		s.status !== "verifying" ||
		s.publications !== 2 ||
		s.observations !== count ||
		!s.delivery ||
		s.delivery.startedAt - s.delivery.workerAt < 12000 ||
		s.saleAt === null ||
		s.saleAt < last ||
		s.saleAt > last + 2000 ||
		s.saleAt >= s.delivery.deliveredAt ||
		s.relay.fill?.lastTradeAt !== s.saleAt ||
		!s.relay.rejected
	)
		return fail(s, "INVALID_TRACE");
	return change(s, "PASS", { status: "ended" });
}
function commit(
	previous: State,
	current: State,
	e: Extract<Event, { type: "COMMIT" }>["event"],
) {
	const r = previous.relay;
	const relay = resolveStopMarketRelay(r, e),
		s = { ...current, relay };
	const now = s.lastAt;
	if (
		!time(e.now) ||
		e.now > now ||
		(e.type !== "BEGIN" && e.now < previous.lastAt)
	)
		return fail(s, "INVALID_TIME");
	if (e.type === "STOP") return stopped(s);
	if (e.type === "FAIL")
		return fail(
			s,
			e.code === "INVALID_BOOK" ||
				e.code === "INVALID_SOURCE" ||
				e.code === "INVALID_SETTLEMENT"
				? "INVALID_STEP"
				: e.code,
		);
	if (e.type === "RECOVER") return fail(s, "UNCERTAIN");
	if (e.type === "RESET") return fail(s);
	if (previous.status === "running" && now >= r.closeAt + 410000)
		return fail(s, "EXPIRED");
	const response = e.type === "BOOK" || e.type === "MISS";
	if (
		response
			? !r.inFlight
			: previous.action !== (e.type === "VERIFIED" ? "VERIFY" : e.type)
	)
		return fail(s);
	if (relay.status === "failed")
		return fail(
			s,
			relay.code === "MISMATCH"
				? "MISMATCH"
				: relay.code === "INVALID_TIME"
					? "INVALID_TIME"
					: relay.code === "INVALID_SEQUENCE"
						? "INVALID_SEQUENCE"
						: "INVALID_STEP",
		);
	if (relay.status === "halted")
		return fail(s, relay.code === "INCOMPLETE" ? "INCOMPLETE" : "INVALID_STEP");
	switch (e.type) {
		case "BEGIN": {
			const due = r.closeAt + 360000;
			if (e.now !== due || previous.lastAt < due || now > due + 500)
				return fail(s, "EXPIRED");
			return change(s, "COMMITTED");
		}
		case "RESERVE":
			return change(s, "COMMITTED");
		case "BOOK":
			return book(s, previous, e);
		case "MISS":
			return fail(s, "INCOMPLETE");
		case "RESULT":
			return s.delivery ? change(s, "COMMITTED") : fail(s);
		case "PUBLISH":
			return publish(s, previous, e.now);
		case "VERIFIED":
			return verified(s);
	}
}
export function resolveStopMarketClock(state: State, event: Event): State {
	const { type, now, civil } = event;
	if (["ended", "failed", "halted"].includes(state.status))
		return type === "RESET" && time(now) && time(civil)
			? initialStopMarketClock()
			: state;
	if (
		!time(now) ||
		!time(civil) ||
		now < state.lastAt ||
		civil < state.lastCivil ||
		Math.abs(civil - now) > 1000
	)
		return fail(state, "INVALID_TIME");
	const s = { ...state, lastAt: now, lastCivil: civil };
	if (type === "STOP") return stopped(s);
	if (type === "FAIL")
		return fail(
			s,
			[
				"INVALID_TIME",
				"INVALID_SEQUENCE",
				"INVALID_TRACE",
				"INVALID_JOURNAL",
				"INVALID_STEP",
				"EXPIRED",
				"MISMATCH",
				"UNCERTAIN",
				"INCOMPLETE",
			].includes(event.code)
				? event.code
				: "INVALID_TRACE",
		);
	if (type === "ARM") return arm(s, event);
	if (s.status === "idle") return fail(s);
	if (type === "COMMIT") return commit(state, s, event.event);
	if (s.status === "running" && now >= s.relay.closeAt + 410000)
		return fail(s, "EXPIRED");
	if (type === "WAKE") return wake(s);
	if (type === "LAUNCH") {
		if (
			s.relay.status !== "computing" ||
			state.code !== "COMMITTED" ||
			s.launchedAt !== null
		)
			return fail(s);
		if (
			!time(event.launchedAt) ||
			event.launchedAt < state.lastAt ||
			event.launchedAt > now
		)
			return fail(s, "INVALID_TIME");
		if (event.launchedAt > s.relay.closeAt + 360500) return fail(s, "EXPIRED");
		return change(s, "LAUNCHED", { launchedAt: event.launchedAt });
	}
	if (type === "DELIVER") return deliver(s, event);
	return fail(s);
}
