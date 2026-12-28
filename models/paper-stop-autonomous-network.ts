import type { AutonomousAttempt as Attempt } from "./paper-stop-autonomous.types.js";
import {
	autonomousHash as hash,
	autonomousPolicy as policy,
	autonomousTime as time,
} from "./paper-stop-autonomous-admission.js";
import type {
	AutonomousNetworkEvent as Event,
	AutonomousNetworkFailure as Failure,
	AutonomousNetworkState as State,
} from "./paper-stop-autonomous-network.types.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

export type * from "./paper-stop-autonomous-network.types.js";

const minute = 60000;
const failures: readonly Failure[] = [
	"INVALID_CONFIG",
	"INVALID_TIME",
	"INVALID_SOURCE",
	"INVALID_JOURNAL",
	"MISMATCH",
	"EXPIRED",
];
const fields: Record<Event["type"], readonly string[]> = {
	OPEN: ["attempt", "run", "routeHash", "keyHash"],
	DISPATCH: ["keyHash"],
	RESULT: ["keyHash", "routeHash", "sentAt", "skewMs"],
	STOP: [],
	RATE_LIMIT: [],
	BUDGET: [],
	WATCH_LOST: [],
	UNCERTAIN: [],
	INCOMPLETE: [],
	FAIL: ["code"],
	RESET: ["generation"],
};
function exact(value: object, keys: readonly string[]) {
	return (
		!!value &&
		typeof value === "object" &&
		(Object.getPrototypeOf(value) === Object.prototype ||
			Object.getPrototypeOf(value) === null) &&
		Reflect.ownKeys(value).length === keys.length &&
		keys.every((k) => {
			const field = Object.getOwnPropertyDescriptor(value, k);
			return field?.enumerable && Object.hasOwn(field, "value");
		})
	);
}
function valid(a: Attempt) {
	if (
		!exact(a, [
			"family",
			"productId",
			"revision",
			"slotAt",
			"generation",
			"parentHash",
			"reservedAt",
		]) ||
		!grid.products.some((p) => p === a.productId) ||
		!Number.isSafeInteger(a.generation) ||
		a.generation < 1 ||
		!Number.isSafeInteger(a.revision) ||
		a.revision < 1 ||
		a.revision > grid.count ||
		!time(a.slotAt) ||
		!time(a.reservedAt) ||
		a.reservedAt < a.slotAt ||
		a.reservedAt > a.slotAt + policy.sendMs
	)
		return false;
	const close = grid.startAt + a.revision * grid.intervalMs;
	const due = close + grid.wakeDelayMs;
	if (a.family === "CANDLE")
		return (
			a.slotAt === due &&
			(hash(a.parentHash) ||
				(a.revision === 1 && a.parentHash === "0".repeat(64)))
		);
	// La protection précédente reste active pendant la collecte et le calcul de la clôture suivante.
	return (
		a.family === "L2" &&
		hash(a.parentHash) &&
		a.slotAt % grid.observers.FAST_5 === 0 &&
		a.slotAt > grid.firstDueAt &&
		a.slotAt >= due &&
		a.slotAt < grid.endAt &&
		a.slotAt < close + grid.intervalMs + policy.publishMs
	);
}
// Vérifier l'intervalle entier avant la remise au marché et à nouveau au retour chez le propriétaire.
export function verifyAutonomousNetworkDeparture(
	attempt: Attempt,
	dispatchedAt: number,
	sentAt: number,
	skewMs: number,
): "VALID" | "EXPIRED" | "INVALID_TIME" {
	if (
		!valid(attempt) ||
		!time(dispatchedAt) ||
		dispatchedAt < attempt.reservedAt ||
		!time(sentAt) ||
		!Number.isSafeInteger(skewMs) ||
		skewMs < 0 ||
		skewMs > policy.sendMs ||
		sentAt - skewMs < dispatchedAt ||
		!time(sentAt + skewMs)
	)
		return "INVALID_TIME";
	return sentAt + skewMs <= attempt.slotAt + policy.sendMs
		? "VALID"
		: "EXPIRED";
}
export function initialAutonomousNetwork(): State {
	return Object.freeze({
		phase: "idle",
		code: "IDLE",
		at: 0,
		attempt: null,
		run: "",
		keyHash: "",
		routeHash: "",
		generation: 0,
		dispatchedAt: null,
		sentAt: null,
		skewMs: null,
		earliestAt: null,
		latestAt: null,
		receivedAt: null,
		debitUntil: null,
	});
}
function change(
	s: State,
	phase: State["phase"],
	code: State["code"],
	patch: Partial<State> = {},
): State {
	return Object.freeze({ ...s, ...patch, phase, code });
}
const fail = (s: State, code: Failure = "INVALID_JOURNAL") =>
	change(s, "failed", code);
function open(s: State, e: Extract<Event, { type: "OPEN" }>) {
	if (s.phase !== "idle") return fail(s);
	const { run, routeHash, keyHash, attempt: a } = e;
	if (run !== "PAPER-C-20270131-v1" || !hash(routeHash) || !hash(keyHash))
		return fail(s, "INVALID_CONFIG");
	if (!valid(a) || (s.generation !== 0 && s.generation !== a.generation))
		return fail(s);
	if (s.at < a.reservedAt) return fail(s, "INVALID_TIME");
	// Le groupe est déjà débité, même si sa confirmation arrive trop tard pour un départ.
	const reserved = change(s, "reserved", "RESERVED", {
		attempt: Object.freeze({ ...a }),
		generation: a.generation,
		run,
		routeHash,
		keyHash,
		debitUntil: a.slotAt + policy.sendMs + minute,
	});
	return s.at > a.slotAt + policy.sendMs ? fail(reserved, "EXPIRED") : reserved;
}
function result(s: State, e: Extract<Event, { type: "RESULT" }>) {
	if (s.phase !== "pending" || !s.attempt || s.dispatchedAt === null)
		return fail(s);
	if (e.keyHash !== s.keyHash || e.routeHash !== s.routeHash)
		return fail(s, "MISMATCH");
	const { sentAt, skewMs, now } = e;
	const timing = verifyAutonomousNetworkDeparture(
		s.attempt,
		s.dispatchedAt,
		sentAt,
		skewMs,
	);
	if (timing === "INVALID_TIME") return fail(s, timing);
	const earliestAt = sentAt - skewMs,
		latestAt = sentAt + skewMs;
	if (timing === "EXPIRED")
		return fail({ ...s, debitUntil: latestAt + minute }, timing);
	if (latestAt > now) return fail(s, "INVALID_TIME");
	const deadline =
		s.attempt.family === "CANDLE"
			? earliestAt + policy.candleMs
			: s.attempt.slotAt + policy.bookMs;
	if (now > deadline) return fail(s, "EXPIRED");
	return change(s, "ended", "RECORDED", {
		sentAt,
		skewMs,
		earliestAt,
		latestAt,
		receivedAt: now,
		debitUntil: latestAt + minute,
	});
}
export function resolveAutonomousNetwork(previous: State, e: Event): State {
	if (["ended", "halted", "failed"].includes(previous.phase)) return previous;
	const type: Event["type"] | undefined =
		e && Object.getOwnPropertyDescriptor(e, "type")?.value;
	if (
		typeof type !== "string" ||
		!Object.hasOwn(fields, type) ||
		!exact(e, ["type", "now", ...fields[type]])
	)
		return fail(previous);
	if (!time(e.now) || e.now < previous.at)
		return fail(previous, "INVALID_TIME");
	const s = { ...previous, at: e.now };
	switch (e.type) {
		case "OPEN":
			return open(s, e);
		case "DISPATCH":
			if (s.phase !== "reserved" || !s.attempt) return fail(s);
			if (e.keyHash !== s.keyHash) return fail(s, "MISMATCH");
			if (s.at > s.attempt.slotAt + policy.sendMs) return fail(s, "EXPIRED");
			return change(s, "pending", "PENDING", { dispatchedAt: s.at });
		case "RESULT":
			return result(s, e);
		case "FAIL":
			return fail(s, failures.includes(e.code) ? e.code : "INVALID_JOURNAL");
		case "RESET":
			if (
				s.phase !== "idle" ||
				!Number.isSafeInteger(e.generation) ||
				e.generation <= s.generation
			)
				return fail(s);
			return change(s, "idle", "IDLE", { generation: e.generation });
		case "STOP":
		case "RATE_LIMIT":
		case "BUDGET":
		case "WATCH_LOST":
		case "UNCERTAIN":
		case "INCOMPLETE":
			return change(s, "halted", e.type);
	}
}
