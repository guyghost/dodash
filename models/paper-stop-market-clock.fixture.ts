import {
	initialStopMarketClock,
	resolveStopMarketClock as step,
} from "./paper-stop-market-clock.js";
import type {
	StopMarketClockEvent as Event,
	StopMarketClockState as State,
} from "./paper-stop-market-clock.types.js";
import {
	beginAt,
	publish,
	reply,
	reserve,
	result,
	start,
} from "./paper-stop-market-relay.fixture.js";
import { hash, T } from "./paper-stop-market-window.fixture.js";
export const first = T + 75000,
	last = T + 670000,
	origin = T + 73205;
export const when = (now: number) => ({ now, civil: now });
export const arm = {
	type: "ARM",
	...when(origin + 3),
	event: { ...start(), sessionId: "clock-INJECTED" },
} as const;
export const armed = () => step(initialStopMarketClock(), arm);
export const wake = (now: number) => ({ type: "WAKE", ...when(now) }) as const;
export const commit = (
	event: Extract<Event, { type: "COMMIT" }>["event"],
	now = event.now,
) => ({ type: "COMMIT", event, ...when(now) }) as const;
export const request = (s: State, now = s.relay.nextAt!, committed = now) =>
	commit({ ...reserve(s.relay), now }, committed);
export function response(s: State, delay = 100) {
	const at = s.relay.nextAt!,
		sentAt = s.lastAt,
		receivedAt = at + delay,
		q = reply(s.relay, at === last);
	return commit({
		...q,
		raw: { ...q.raw, time: sentAt },
		sentAt,
		receivedAt,
		now: receivedAt,
	});
}
export function observe(
	s: State,
	until: number,
	emit: (e: Event) => void = () => {},
) {
	function send(e: Event) {
		emit(e);
		s = step(s, e);
		if (s.status !== "running") throw Error(s.code);
	}
	while (s.relay.nextAt !== null && s.relay.nextAt < until) {
		send(wake(Math.max(s.lastAt, s.relay.nextAt)));
		send(request(s, s.lastAt));
		send(response(s));
	}
	return s;
}
export const begin = (now = beginAt, confirmed = now) =>
	commit({ type: "BEGIN", now, connectorHash: hash }, confirmed);
export const launch = (launchedAt = beginAt) =>
	({ type: "LAUNCH", ...when(launchedAt), launchedAt }) as const;
export function delivery(
	launchedAt: number,
	deliveredAt: number,
	now = deliveredAt,
) {
	const workerAt = launchedAt + 1;
	return {
		type: "DELIVER",
		...when(now),
		launchedAt,
		workerAt,
		startedAt: workerAt + (launchedAt >= last - 10000 ? 12000 : 0),
		finishedAt: deliveredAt - 1,
		deliveredAt,
	} as const;
}
export const before = () => observe(armed(), beginAt);
export function computing() {
	const s = step(before(), wake(beginAt));
	return step(step(s, begin()), launch());
}
export function ready(at = beginAt + 4200) {
	let s = observe(computing(), at);
	s = step(s, delivery(beginAt, at));
	s = step(s, wake(at));
	return step(step(s, commit(result(s.relay, undefined, at))), wake(at));
}
export function trace() {
	const events: Event[] = [];
	let s = initialStopMarketClock();
	const emit = (e: Event) => events.push(e);
	function send(e: Event) {
		emit(e);
		s = step(s, e);
		if (["failed", "halted"].includes(s.status)) throw Error(s.code);
	}
	send(arm);
	for (const [beginning, duration] of [
		[beginAt, 9245],
		[last - 10000, 15200],
	] as const) {
		s = observe(s, beginning, emit);
		send(wake(beginning + 3));
		send(begin(beginning, beginning + 5));
		send(launch(beginning + 7));
		const at = beginning + duration;
		s = observe(s, at, emit);
		send(delivery(beginning + 7, at));
		send(wake(at + 1));
		send(commit(result(s.relay, undefined, at + 1), at + 4));
		send(wake(at + 5));
		send(wake(at + 7));
		send(commit(publish(s.relay, at + 7), at + 8));
	}
	send(wake(s.lastAt));
	send(
		commit({ type: "VERIFIED", now: s.lastAt + 120000, hash: s.relay.hash }),
	);
	return { events, state: s };
}
