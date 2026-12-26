import {
	initialPaperStopAutonomous,
	resolvePaperStopAutonomous as step,
} from "./paper-stop-autonomous.js";
import type {
	AutonomousAttempt,
	AutonomousMode,
	AutonomousPositions,
	PaperStopAutonomousEvent as Event,
	PaperStopAutonomousState as State,
} from "./paper-stop-autonomous.types.js";
import { continuousStart, dayMs } from "./paper-stop-autonomous-admission.js";
import { STOP_DAY } from "./paper-stop-day.js";
export const ids = STOP_DAY.products,
	owner = "owner",
	hash = (i: number) => i.toString(16).padStart(64, "0"),
	first = STOP_DAY.firstDueAt;
export const flat: AutonomousPositions = Object.fromEntries(
	ids.map((id) => [id, null]),
);
export const open = (
	enteredAt = STOP_DAY.firstClose,
	n = 1,
	stop = 99,
): AutonomousPositions =>
	Object.fromEntries(
		ids.map((id, i) => [
			id,
			i < n ? { enteredAt, stop, side: "LONG", quantity: 1 } : null,
		]),
	);
export function simulate(mode: AutonomousMode = "DAY") {
	const startAt = mode === "DAY" ? STOP_DAY.startAt : continuousStart,
		now = startAt + 350000;
	return {
		type: "SIMULATE",
		mode,
		now,
		run: "SIM-PAPER-C",
		owner,
		hash: hash(1),
		leaseUntil: startAt + dayMs + 300000,
		watchUntil: now + 300000,
	} as const;
}
export const start = (mode?: AutonomousMode) =>
	step(initialPaperStopAutonomous(), simulate(mode));
export const candles = (s: State, now = s.closeAt + 60000) =>
	({ type: "RESERVE", owner, now, revision: s.revision + 1 }) as const;
export const result = (
	a: AutonomousAttempt,
	sentAt = a.slotAt,
	receivedAt = sentAt + 10,
) =>
	({
		type: "RESULT",
		owner,
		now: receivedAt,
		revision: a.revision,
		productId: a.productId,
		sentAt,
		receivedAt,
		ok: true,
	}) as const;
export const l2 = (s: State, now = s.nextAt!) =>
	({ type: "RESERVE_L2", owner, now, slotAt: s.nextAt! }) as const;
export const quote = (a: AutonomousAttempt, hit = false, delay = 100) =>
	({
		type: "BOOK",
		owner,
		...a,
		sentAt: a.reservedAt,
		receivedAt: a.slotAt + delay,
		now: a.slotAt + delay,
		bookAt: a.slotAt,
		bid: hit ? 99 : 102,
		fillHash: hit ? hash(1024) : null,
		...(hit
			? {
					bookHash: hash(
						3000 + (ids as readonly string[]).indexOf(a.productId),
					),
				}
			: {}),
	}) as const;
export const grid = (s: State) =>
	({
		type: "GRID_VERIFIED",
		owner,
		now: s.lastAt,
		revision: s.revision + 1,
		hash: hash(2),
	}) as const;
export const candidate = (s: State, now = s.lastAt + 10) =>
	({
		type: "CANDIDATE",
		owner,
		now,
		deliveredAt: now,
		token: s.token!,
		hash: hash(3),
	}) as const;
export const publish = (
	s: State,
	positions: AutonomousPositions = flat,
	now = s.lastAt + 10,
) =>
	({
		type: "PUBLISH",
		owner,
		now,
		decidedAt: now,
		token: s.token!,
		hash: hash(10 + s.revision),
		positions,
		merged: !!s.late,
	}) as const;
export function send(s: State, e: Event, events?: Event[]) {
	events?.push(e);
	const next = step(s, e);
	if (next.status === "halted" || next.status === "failed")
		throw Error(`${e.type} ${next.code} at ${s.revision}`);
	return next;
}
export function until(s: State, at: number, events?: Event[]) {
	while (true) {
		const watch = s.watchUntil - 60000;
		if (watch <= at && (s.nextAt === null || watch <= s.nextAt)) {
			s = send(
				s,
				{ type: "WATCH", now: watch, watchUntil: watch + 300000 },
				events,
			);
			continue;
		}
		if (s.nextAt === null || s.nextAt >= at) return s;
		s = send(s, l2(s), events);
		for (const a of s.inFlight.filter((a) => a.family === "L2"))
			s = send(s, quote(a), events);
	}
}
export function compute(s = start(), events?: Event[]) {
	const due = s.closeAt + 60000;
	s = until(s, due, events);
	s = send(s, candles(s), events);
	if (s.nextAt === due) s = send(s, l2(s), events);
	for (const a of s.inFlight)
		s = send(s, a.family === "CANDLE" ? result(a) : quote(a), events);
	return send(s, grid(s), events);
}
export function cycle(s: State, positions = flat, events?: Event[]) {
	s = compute(s, events);
	s = send(s, candidate(s), events);
	return send(s, publish(s, positions), events);
}
export function day(
	mode: AutonomousMode = "DAY",
	events?: Event[],
	count = 288,
) {
	let s = send(initialPaperStopAutonomous(), simulate(mode), events);
	for (let i = 0; i < count; i++) s = cycle(s, flat, events);
	return s;
}
export const finish = (s: State) =>
	({ type: "FINISH", now: s.lastAt, owner }) as const;
export const reconcile = (s: State) =>
	({
		type: "RECONCILED",
		now: s.lastAt + 1,
		owner,
		verified: true,
		hash: s.bookHash,
	}) as const;
export const renew = (s: State) =>
	({
		type: "RENEW",
		now: s.lastAt + 1,
		owner,
		reconciled: true,
		budget: true,
		hash: s.bookHash,
		leaseUntil: s.endAt + dayMs + 300000,
	}) as const;
