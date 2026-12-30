import {
	autonomousGates,
	autonomousHash,
	autonomousPolicy,
	autonomousTime,
	autonomousWatch,
} from "./paper-stop-autonomous-admission.js";
import { planAutonomousEarly } from "./paper-stop-autonomous-early.js";
import type {
	EarlyHandoffFailure,
	EarlyHandoffRole,
	EarlyHandoffEvent as Event,
	EarlyHandoffState as State,
} from "./paper-stop-autonomous-handoff.types.js";

export type * from "./paper-stop-autonomous-handoff.types.js";

const failures: readonly EarlyHandoffFailure[] = [
	"INVALID_TIME",
	"EXPIRED",
	"INVALID_PROOF",
	"CONFLICT",
	"INCOMPLETE",
	"UNCERTAIN",
];
const roles = (): readonly EarlyHandoffRole[] =>
	Object.freeze([
		"AUDITOR",
		"COMMAND",
		"REMOTE",
		"CALENDAR",
		"PILOT",
		...autonomousGates,
		"OBSERVER",
	] as const);
export function initialEarlyHandoff(): State {
	return Object.freeze({
		phase: "idle",
		reason: null,
		missing: roles(),
		marginMs: null,
		at: 0,
		startAt: null,
		issuedAt: null,
		watchUntil: null,
		qualificationHash: null,
		sessionHash: null,
	});
}

// Only compact, already checked metadata crosses the adapter boundary.
function exact(event: Event, ...fields: string[]) {
	return (
		Object.getPrototypeOf(event) === Object.prototype &&
		Reflect.ownKeys(event).length === fields.length + 1 &&
		Object.hasOwn(event, "type") &&
		fields.every((key) => Object.hasOwn(event, key))
	);
}
export function resolveEarlyHandoff(s: State, e: Event): State {
	if (s.phase === "failed" || s.phase === "halted" || s.phase === "complete")
		return e?.type === "RESET" && exact(e) ? initialEarlyHandoff() : s;
	const timed =
		e && e.type !== "RESET" && autonomousTime(e.now) && e.now >= s.at;
	const at = timed ? e.now : s.at;
	const marginMs =
		s.startAt === null || s.watchUntil === null
			? null
			: Math.min(s.startAt, s.watchUntil) - at;
	const next = (phase: State["phase"], patch: Partial<State> = {}): State =>
		Object.freeze({ ...s, phase, at, marginMs, ...patch });
	const fail = (reason: EarlyHandoffFailure) => next("failed", { reason });
	if (!e || typeof e !== "object") return fail("INVALID_PROOF");
	if (e.type === "RESET") return fail("CONFLICT");
	if (e.type === "VETO") return next("halted", { reason: "STOP" });
	if (!timed) return fail("INVALID_TIME");
	if (e.type === "REJECTED")
		return fail(
			exact(e, "now", "reason") && failures.includes(e.reason)
				? e.reason
				: "INVALID_PROOF",
		);
	if (e.type === "AUDIT_CHECKED") {
		if (s.phase !== "idle") return fail("CONFLICT");
		if (
			!exact(e, "now", "qualifiedAt", "reservations", "qualificationHash") ||
			!autonomousHash(e.qualificationHash)
		)
			return fail("INVALID_PROOF");
		if (!autonomousTime(e.qualifiedAt) || e.qualifiedAt > at)
			return fail("INVALID_TIME");
		const plan = planAutonomousEarly(e.qualifiedAt, e.reservations);
		if (plan === "BLOCKED") return fail("INVALID_PROOF");
		if (at >= plan.startAt) return fail("EXPIRED");
		return next("audited", {
			startAt: plan.startAt,
			qualificationHash: e.qualificationHash,
			missing: Object.freeze(s.missing.slice(1)),
		});
	}
	if (e.type === "CHALLENGE_BOUND") {
		if (s.phase !== "audited" || s.startAt === null) return fail("CONFLICT");
		if (
			!exact(e, "now", "qualificationHash", "sessionHash", "watchUntil") ||
			!autonomousHash(e.sessionHash) ||
			!autonomousHash(e.qualificationHash)
		)
			return fail("INVALID_PROOF");
		if (
			e.qualificationHash !== s.qualificationHash ||
			e.sessionHash === s.qualificationHash
		)
			return fail("CONFLICT");
		if (!autonomousTime(e.watchUntil) || at < s.startAt - 1800000)
			return fail("INVALID_TIME");
		const marginMs = Math.min(s.startAt, e.watchUntil) - at;
		if (marginMs <= 0) return fail("EXPIRED");
		return next("collecting", {
			issuedAt: at,
			watchUntil: e.watchUntil,
			sessionHash: e.sessionHash,
			marginMs,
		});
	}
	if (
		e.type !== "ROLE_CHECKED" &&
		e.type !== "DELIVERY_STARTED" &&
		e.type !== "DELIVERY_CHECKED"
	)
		return fail("INVALID_PROOF");
	if (!autonomousHash(e.sessionHash)) return fail("INVALID_PROOF");
	if (
		e.sessionHash !== s.sessionHash ||
		s.startAt === null ||
		s.watchUntil === null ||
		s.issuedAt === null
	)
		return fail("CONFLICT");
	if (marginMs !== null && marginMs <= 0) return fail("EXPIRED");
	if (e.type === "ROLE_CHECKED") {
		const observer = e.role === "OBSERVER";
		if (
			!exact(
				e,
				"now",
				"sessionHash",
				"role",
				...(observer ? ["observedAt"] : []),
			) ||
			!roles().includes(e.role)
		)
			return fail("INVALID_PROOF");
		if (s.phase !== "collecting" || !s.missing.includes(e.role))
			return fail("CONFLICT");
		if (
			observer &&
			(!autonomousTime(e.observedAt) ||
				e.observedAt < s.issuedAt ||
				e.observedAt > at ||
				!autonomousWatch(e.observedAt, s.watchUntil))
		)
			return fail("INVALID_TIME");
		const missing = Object.freeze(s.missing.filter((role) => role !== e.role));
		return next(missing.length ? "collecting" : "assembled", { missing });
	}
	if (!exact(e, "now", "sessionHash")) return fail("INVALID_PROOF");
	if (s.missing.length) return fail("INCOMPLETE");
	const starting = e.type === "DELIVERY_STARTED";
	if (s.phase !== (starting ? "assembled" : "checking"))
		return fail("CONFLICT");
	if (
		at <= s.startAt - autonomousPolicy.watchMs ||
		!autonomousWatch(at, s.watchUntil)
	)
		return fail("INVALID_TIME");
	return next(starting ? "checking" : "complete");
}
