import type {
	AutonomousEarlyFailure,
	EarlyPlan,
	EarlyReservation,
	AutonomousEarlyEvent as Event,
	AutonomousEarlyState as State,
} from "./paper-stop-autonomous-early.types.js";

export type * from "./paper-stop-autonomous-early.types.js";

// Standalone: admission itself consumes this calendar. The only exception is
// the known P1.1b interval, never an interval passed in by a caller.
const day = 86400000;
const time = (v: number) =>
	Number.isSafeInteger(v) && v >= 0 && v <= 8640000000000000;
const hash = (v: string) =>
	typeof v === "string" && /^[a-f0-9]{64}$/.test(v) && v !== "0".repeat(64);
const id = (v: string) =>
	typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
function exact(value: object, keys: string[]) {
	return (
		!!value &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Object.keys(value).length === keys.length &&
		keys.every((k) => Object.hasOwn(value, k))
	);
}
export function planAutonomousEarly(
	qualifiedAt: number,
	reservations: readonly EarlyReservation[],
): EarlyPlan | "BLOCKED" {
	if (
		!time(qualifiedAt) ||
		qualifiedAt < Date.UTC(2026, 11, 28, 22) ||
		qualifiedAt > Date.UTC(2027, 0, 2, 22) ||
		!Array.isArray(reservations) ||
		reservations.length > 128
	)
		return "BLOCKED";
	const startAt = Math.max(
		Date.UTC(2026, 11, 30),
		Math.ceil((qualifiedAt + 7200000) / day) * day,
	);
	const archiveStart = startAt - 200 * 300000,
		endAt = startAt + day,
		leaseUntil = endAt + 900000;
	if (
		archiveStart < Date.UTC(2026, 11, 20) ||
		leaseUntil >= Date.UTC(2027, 0, 5)
	)
		return "BLOCKED";
	for (const r of reservations) {
		if (
			!exact(r, ["archiveStart", "lastDueAt"]) ||
			!time(r.archiveStart) ||
			!time(r.lastDueAt) ||
			r.lastDueAt < r.archiveStart ||
			(r.archiveStart <= leaseUntil && r.lastDueAt >= archiveStart)
		)
			return "BLOCKED";
	}
	const date = new Date(startAt).toISOString().slice(0, 10).replaceAll("-", "");
	return Object.freeze({
		run: `PAPER-C-EARLY-${date}-v1`,
		startAt,
		archiveStart,
		endAt,
		firstDueAt: startAt + 360000,
		lastDueAt: endAt + 60000,
		leaseUntil,
		qualifiedAt,
	});
}
export function initialAutonomousEarly(): State {
	return Object.freeze({
		phase: "idle",
		code: "IDLE",
		at: 0,
		generation: 1,
		plan: null,
		codeHash: "",
		configHash: "",
		image: "",
		workerVersion: "",
		qualificationHash: "",
		hash: "",
		owner: null,
		root: "",
		watchUntil: 0,
		consumed: Object.freeze([]),
	});
}
const head = "run hash owner root confirmed";
const fields: Record<Event["type"], string> = {
	STAGED: "codeHash configHash image testsHash rollbackHash isolated",
	DEPLOYED: "codeHash configHash image workerVersion exclusive independent",
	QUALIFIED:
		"workerVersion image qualificationHash startedAt verified closed reservations",
	INSPECTED:
		"workerVersion image qualificationHash plan reservations hash owner challenge watchUntil protocol profile verified exclusive embargo approved",
	CONFIRMED: `${head} armed simulated seq`,
	RECOVERED: `${head} previousOwner`,
	FINISHED: `${head} publications decisions`,
	CLOSED: "run hash finishRoot matched closed owner alarm inFlight instances",
	STOP: "",
	RESET: "",
	FAIL: "code",
	HALT: "code",
};
function matches(plan: EarlyPlan, received: EarlyPlan) {
	const keys = Object.keys(plan) as (keyof EarlyPlan)[];
	return exact(received, keys) && keys.every((k) => received[k] === plan[k]);
}
function reduce(s: State, e: Event): State {
	const { now, generation, type } = e;
	const validTime = time(now) && now >= s.at;
	const at = validTime ? now : s.at;
	const fail = (code: AutonomousEarlyFailure): State => ({
		...s,
		phase: "failed",
		code,
		at,
	});
	const shape =
		typeof type === "string" &&
		Object.hasOwn(fields, type) &&
		exact(e, [
			"type",
			"now",
			"generation",
			...(fields[type] ? fields[type].split(" ") : []),
		]);
	if (s.phase === "sealed" || s.phase === "failed" || s.phase === "halted") {
		if (
			type !== "RESET" ||
			!shape ||
			!validTime ||
			!Number.isSafeInteger(generation) ||
			generation !== s.generation + 1
		)
			return s;
		return {
			...initialAutonomousEarly(),
			at,
			generation,
			consumed: s.consumed,
		};
	}
	if (type === "STOP") return { ...s, phase: "halted", code: "STOP", at };
	if (!validTime) return fail("INVALID_TIME");
	if (generation !== s.generation) return fail("INVALID_CONFIG");
	const blocked: State = { ...s, at, code: "BLOCKED" };
	if (!shape)
		return type === "INSPECTED" && s.phase === "planned"
			? blocked
			: fail("INVALID_PROOF");
	const { plan } = s;
	if (type === "HALT")
		return [
			"STOP",
			"BUDGET",
			"RATE_LIMIT",
			"WATCH_LOST",
			"UNCERTAIN",
			"INCOMPLETE",
			"CONFLICT",
		].includes(e.code)
			? { ...s, phase: "halted", code: e.code, at }
			: fail("INVALID_CONFIG");
	if (type === "FAIL")
		return [
			"INVALID_CONFIG",
			"INVALID_TIME",
			"INVALID_PROOF",
			"INVALID_JOURNAL",
			"MISMATCH",
			"EXPIRED",
		].includes(e.code)
			? fail(e.code)
			: fail("INVALID_CONFIG");
	if (plan && now >= plan.leaseUntil) return fail("EXPIRED");
	switch (type) {
		case "STAGED": {
			const { codeHash, configHash, image } = e;
			if (
				s.phase !== "idle" ||
				![codeHash, configHash, e.testsHash, e.rollbackHash].every(hash) ||
				typeof image !== "string" ||
				!image.startsWith("sha256:") ||
				!hash(image.slice(7)) ||
				e.isolated !== true
			)
				return fail("INVALID_CONFIG");
			return {
				...s,
				phase: "staged",
				code: "STAGED",
				at,
				codeHash,
				configHash,
				image,
			};
		}
		case "DEPLOYED":
			if (
				s.phase !== "staged" ||
				e.codeHash !== s.codeHash ||
				e.configHash !== s.configHash ||
				e.image !== s.image ||
				e.exclusive !== true ||
				e.independent !== true ||
				typeof e.workerVersion !== "string" ||
				!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
					e.workerVersion,
				)
			)
				return fail("INVALID_CONFIG");
			return {
				...s,
				at,
				phase: "locked",
				code: "LOCKED",
				workerVersion: e.workerVersion,
			};
		case "QUALIFIED": {
			if (
				s.phase !== "locked" ||
				e.workerVersion !== s.workerVersion ||
				e.image !== s.image ||
				!hash(e.qualificationHash) ||
				s.consumed.includes(e.qualificationHash) ||
				e.closed !== true ||
				e.verified !== true
			)
				return fail("INVALID_PROOF");
			if (
				!time(e.startedAt) ||
				e.startedAt < s.at ||
				e.startedAt > now ||
				now - e.startedAt > 1800000
			)
				return fail("INVALID_TIME");
			const candidate = planAutonomousEarly(now, []);
			if (candidate === "BLOCKED") return fail("INVALID_TIME");
			const consumed = Object.freeze([
				...s.consumed,
				e.qualificationHash,
				candidate.run,
			]);
			if (
				s.consumed.includes(candidate.run) ||
				planAutonomousEarly(now, e.reservations) === "BLOCKED"
			)
				return { ...s, at, phase: "halted", code: "CONFLICT", consumed };
			return {
				...s,
				at,
				phase: "planned",
				code: "PLANNED",
				qualificationHash: e.qualificationHash,
				plan: candidate,
				consumed,
			};
		}
		case "INSPECTED": {
			if (s.phase !== "planned" || !plan) return fail("INVALID_PROOF");
			if (now >= plan.startAt) return fail("EXPIRED");
			if (!hash(e.challenge) || s.consumed.includes(e.challenge))
				return blocked;
			const consumed = Object.freeze([...s.consumed, e.challenge]);
			if (
				e.workerVersion !== s.workerVersion ||
				e.image !== s.image ||
				e.qualificationHash !== s.qualificationHash ||
				!matches(plan, e.plan) ||
				planAutonomousEarly(plan.qualifiedAt, e.reservations) === "BLOCKED" ||
				!hash(e.hash) ||
				!id(e.owner) ||
				!time(e.watchUntil) ||
				e.watchUntil <= now ||
				e.watchUntil - now > 300000 ||
				e.protocol !== "P2.1z10-v1" ||
				e.profile !== "CLOUDFLARE_SHARED_V1" ||
				e.verified !== true ||
				e.exclusive !== true ||
				e.embargo !== true ||
				e.approved !== true
			)
				return { ...blocked, consumed };
			return {
				...s,
				at,
				phase: "pending",
				code: "PENDING",
				hash: e.hash,
				owner: e.owner,
				watchUntil: e.watchUntil,
				consumed,
			};
		}
		case "CONFIRMED":
		case "RECOVERED":
		case "FINISHED": {
			if (
				!plan ||
				e.run !== plan.run ||
				e.hash !== s.hash ||
				e.confirmed !== true ||
				!hash(e.root) ||
				e.root === s.root
			)
				return fail("INVALID_JOURNAL");
			if (type === "RECOVERED") {
				if (
					s.phase !== "running" ||
					e.previousOwner !== s.owner ||
					!id(e.owner) ||
					e.owner === s.owner
				)
					return fail("INVALID_JOURNAL");
				return { ...s, at, owner: e.owner, root: e.root };
			}
			if (e.owner !== s.owner) return fail("INVALID_JOURNAL");
			if (type === "CONFIRMED") {
				if (
					s.phase !== "pending" ||
					e.seq !== 1 ||
					e.armed !== true ||
					e.simulated !== false
				)
					return fail("INVALID_JOURNAL");
				if (now >= plan.startAt || now >= s.watchUntil) return fail("EXPIRED");
				return { ...s, at, phase: "running", code: "RUNNING", root: e.root };
			}
			if (
				s.phase !== "running" ||
				now < plan.lastDueAt ||
				e.publications !== 288 ||
				e.decisions !== 1152
			)
				return fail("INVALID_JOURNAL");
			return { ...s, at, phase: "verifying", code: "VERIFYING", root: e.root };
		}
		case "CLOSED":
			if (
				s.phase !== "verifying" ||
				e.run !== plan?.run ||
				e.hash !== s.hash ||
				e.finishRoot !== s.root ||
				e.matched !== true
			)
				return fail("MISMATCH");
			if (
				e.closed !== true ||
				e.owner !== null ||
				e.alarm !== null ||
				e.inFlight !== 0 ||
				e.instances !== 0
			)
				return { ...s, at, phase: "halted", code: "UNCERTAIN" };
			return { ...s, at, phase: "sealed", code: "SEALED", owner: null };
		default:
			return fail("INVALID_CONFIG");
	}
}
export function resolveAutonomousEarly(s: State, e: Event): State {
	return Object.freeze(reduce(s, e));
}
