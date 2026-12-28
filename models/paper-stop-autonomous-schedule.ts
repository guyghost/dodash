import type {
	AutonomousAttempt as Attempt,
	AutonomousFailure,
	AutonomousHalt,
	PaperStopAutonomousState as State,
} from "./paper-stop-autonomous.types.js";
import {
	autonomousId,
	dayMs,
	autonomousHash as digest,
	autonomousPolicy as policy,
	autonomousTime as time,
} from "./paper-stop-autonomous-admission.js";
import { planAutonomousEarly } from "./paper-stop-autonomous-early.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";
export const terminal = (s: State) =>
	["ended", "failed", "halted"].includes(s.status);
export const movable = (s: State) =>
	s.status === "waiting" || s.status === "watching";
export const finished = (s: State) => s.revision === grid.count * s.segment;
export const positive = (n: number) => Number.isFinite(n) && n > 0;
export function candleAt(s: State) {
	return movable(s) && !(finished(s) && s.mode !== "CONTINUOUS")
		? s.closeAt + grid.wakeDelayMs
		: null;
}
function nextSlot(s: State) {
	let next = Infinity;
	for (const id of grid.products) {
		const p = s.positions[id];
		if (p && !s.inFlight.some((a) => a.family === "L2" && a.productId === id))
			next = Math.min(next, p.nextAt);
	}
	return !Number.isFinite(next) || (s.mode !== "CONTINUOUS" && next >= s.endAt)
		? null
		: next;
}
function timeout(a: Attempt) {
	return a.family === "CANDLE"
		? a.slotAt + policy.sendMs + policy.candleMs
		: a.slotAt + policy.bookMs;
}
function due(s: State, nextAt: number | null) {
	return Math.min(
		s.watchUntil,
		s.leaseUntil,
		nextAt ?? Infinity,
		candleAt(s) ?? Infinity,
		movable(s) || s.status === "verifying"
			? Infinity
			: s.closeAt + policy.publishMs,
		...s.inFlight.map(timeout),
	);
}
export function update(
	s: State,
	code: State["code"],
	patch: Partial<State> = {},
): State {
	const next = { ...s, ...patch, code };
	const nextAt = nextSlot(next);
	return Object.freeze({ ...next, nextAt, dueAt: due(next, nextAt) });
}
function stop(
	s: State,
	status: "failed" | "halted" | "ended",
	code: State["code"],
): State {
	return Object.freeze({
		...s,
		status,
		code,
		owner: null,
		dueAt: null,
		nextAt: null,
		inFlight: Object.freeze([]),
		token: null,
	});
}
export const fail = (s: State, code: AutonomousFailure = "INVALID_JOURNAL") =>
	stop(s, "failed", code);
export const halt = (s: State, code: AutonomousHalt = "INCOMPLETE") =>
	stop(s, "halted", code);
export const complete = (s: State) => stop(s, "ended", "COMPLETE");
// Retard mesuré sur la grille absolue, jamais sur la fin d'une lecture précédente.
export function expired(s: State, now: number, responding?: Attempt) {
	if (
		now >= s.leaseUntil ||
		(!movable(s) &&
			s.status !== "verifying" &&
			now >= s.closeAt + policy.publishMs)
	)
		return fail(s, "EXPIRED");
	if (now >= s.watchUntil) return halt(s, "WATCH_LOST");
	const candle = candleAt(s);
	if (candle !== null && now > candle + policy.sendMs)
		return fail(s, "EXPIRED");
	if (
		(s.nextAt !== null && now > s.nextAt + policy.sendMs) ||
		s.inFlight.some((a) => a !== responding && now > timeout(a))
	)
		return halt(s);
	return null;
}
function validMode(s: State) {
	if (s.mode !== "EARLY")
		return (
			(s.mode === "DAY" || s.mode === "CONTINUOUS") &&
			!Object.hasOwn(s, "qualifiedAt")
		);
	if (s.segment !== 1 || s.leaseUntil !== s.endAt + 900000) return false;
	if (s.simulated === true)
		return (
			!Object.hasOwn(s, "qualifiedAt") &&
			s.run === "SIM-EARLY-20261230-v1" &&
			s.startAt === Date.UTC(2026, 11, 30)
		);
	if (
		s.simulated !== false ||
		s.qualifiedAt === undefined ||
		s.qualifiedAt > s.lastAt
	)
		return false;
	const plan = planAutonomousEarly(s.qualifiedAt, []);
	return plan !== "BLOCKED" && plan.startAt === s.startAt && plan.run === s.run;
}
export function inspectPaperStopAutonomous(
	s: State | null | undefined,
	now: number,
) {
	if (
		!s ||
		!time(now) ||
		!time(s.lastAt) ||
		now < s.lastAt ||
		s.status === "idle"
	)
		return "UNAVAILABLE";
	if (s.status === "failed") return "FAILED";
	if (s.status === "halted") return "STOPPED";
	if (
		!s.summary ||
		!s.positions ||
		!Array.isArray(s.inFlight) ||
		!autonomousId(s.run) ||
		!digest(s.hash) ||
		(s.revision === 0 ? s.bookHash !== "0".repeat(64) : !digest(s.bookHash)) ||
		!time(s.generation) ||
		s.generation < 1 ||
		!time(s.startAt) ||
		s.endAt !== s.startAt + dayMs * s.segment ||
		!validMode(s) ||
		!time(s.revision) ||
		!time(s.segment) ||
		s.segment < 1 ||
		s.revision > grid.count * s.segment ||
		s.summary.publications !== s.revision ||
		s.summary.decisions !== grid.products.length * s.revision ||
		s.closeAt !== s.startAt + (s.revision + 1) * grid.intervalMs ||
		!time(s.leaseUntil) ||
		!time(s.watchUntil) ||
		s.inFlight.length > 8 ||
		!grid.products.every((id) => {
			const p = s.positions[id];
			return (
				p === null ||
				(p?.side === "LONG" &&
					positive(p.stop) &&
					positive(p.quantity) &&
					time(p.enteredAt) &&
					time(p.nextAt) &&
					p.nextAt % 5000 === 0)
			);
		})
	)
		return "UNAVAILABLE";
	if (s.status === "ended")
		return s.code === "COMPLETE" &&
			finished(s) &&
			!s.owner &&
			!s.inFlight.length
			? "COMPLETE"
			: "UNAVAILABLE";
	if (
		![
			"waiting",
			"watching",
			"collecting",
			"computing",
			"ready",
			"verifying",
		].includes(s.status) ||
		!s.owner ||
		!autonomousId(s.owner) ||
		s.inFlight.some(
			(a, i) =>
				!a ||
				!time(a.reservedAt) ||
				a.reservedAt > s.lastAt ||
				!time(a.slotAt) ||
				a.reservedAt < a.slotAt ||
				a.reservedAt > a.slotAt + policy.sendMs ||
				(s.revision === 0
					? a.parentHash !== s.bookHash
					: !digest(a.parentHash)) ||
				!time(a.generation) ||
				a.generation < 1 ||
				a.generation > s.generation ||
				!grid.products.some((id) => id === a.productId) ||
				s.inFlight
					.slice(0, i)
					.some((b) => b.family === a.family && b.productId === a.productId) ||
				(a.family === "CANDLE"
					? s.status !== "collecting" ||
						a.revision !== s.revision + 1 ||
						a.slotAt !== s.closeAt + grid.wakeDelayMs
					: a.family !== "L2" ||
						a.revision !== s.revision ||
						a.slotAt !== s.positions[a.productId]?.nextAt),
		) ||
		s.nextAt !== nextSlot(s) ||
		s.dueAt !== due(s, s.nextAt)
	)
		return "UNAVAILABLE";
	if (expired(s, now)) return "STALE";
	return s.status === "waiting" && s.dueAt !== null && now < s.dueAt
		? "WAITING"
		: "HEALTHY";
}
