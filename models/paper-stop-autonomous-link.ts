import {
	autonomousWatch,
	autonomousHash as hash,
	autonomousTime as time,
} from "./paper-stop-autonomous-admission.js";
import type {
	LinkEvent,
	LinkReason,
	LinkState,
} from "./paper-stop-autonomous-link.types.js";
import type { AutonomousNetworkFailure } from "./paper-stop-autonomous-network.types.js";

export type * from "./paper-stop-autonomous-link.types.js";

const failures: readonly AutonomousNetworkFailure[] = [
	"INVALID_CONFIG",
	"INVALID_TIME",
	"INVALID_SOURCE",
	"INVALID_JOURNAL",
	"MISMATCH",
	"EXPIRED",
];
const failure = (reason: LinkReason) =>
	failures.includes(reason as AutonomousNetworkFailure);
const fields: Record<LinkEvent["type"], string[]> = {
	OPEN: [
		"session",
		"generation",
		"profile",
		"routeHash",
		"targetHash",
		"peerHash",
		"leaseUntil",
		"watchUntil",
	],
	RESERVE: ["groupHash", "keys"],
	RESERVED: ["groupHash"],
	READ: ["keyHash"],
	RECEIVED: ["keyHash"],
	STOP: [],
	RATE_LIMIT: [],
	BUDGET: [],
	WATCH_LOST: [],
	INCOMPLETE: [],
	UNCERTAIN: [],
	STOPPED: [],
	TIMEOUT: [],
	FAIL: ["code"],
	RESET: ["session", "generation"],
};
function data(o: object, k: string) {
	const d = Object.getOwnPropertyDescriptor(o, k);
	return d?.enumerable && "value" in d;
}
function valid(e: LinkEvent) {
	if (
		!e ||
		typeof e !== "object" ||
		(Object.getPrototypeOf(e) !== Object.prototype &&
			Object.getPrototypeOf(e) !== null) ||
		!data(e, "type") ||
		typeof e.type !== "string" ||
		!Object.hasOwn(fields, e.type)
	)
		return false;
	const keys = fields[e.type];
	return (
		Reflect.ownKeys(e).length === keys.length + 2 &&
		data(e, "now") &&
		keys.every((k) => data(e, k))
	);
}
function vector(keys: readonly string[]) {
	if (
		!Array.isArray(keys) ||
		Object.getPrototypeOf(keys) !== Array.prototype ||
		keys.length < 1 ||
		keys.length > 8 ||
		Reflect.ownKeys(keys).length !== keys.length + 1
	)
		return false;
	for (let i = 0; i < keys.length; i++)
		if (!data(keys, String(i)) || !hash(keys[i])) return false;
	return new Set(keys).size === keys.length;
}
function frozen(s: LinkState): LinkState {
	for (const a of [s.keys, s.sessions, s.groups, s.available, s.inFlight])
		Object.freeze(a);
	if (s.pending) {
		Object.freeze(s.pending.keys);
		Object.freeze(s.pending);
	}
	return Object.freeze(s);
}
export function initialAutonomousLink(): LinkState {
	return frozen({
		phase: "idle",
		code: "IDLE",
		at: 0,
		reason: null,
		confirmed: false,
		profile: null,
		session: "",
		generation: 0,
		routeHash: "",
		targetHash: "",
		peerHash: "",
		leaseUntil: 0,
		watchUntil: 0,
		pending: null,
		available: [],
		inFlight: [],
		sessions: [],
		groups: [],
		keys: [],
	});
}
function veto(s: LinkState, reason: LinkReason): LinkState {
	return {
		...s,
		phase: s.phase === "idle" ? "failed" : "stopping",
		code: reason,
		reason,
		pending: null,
		available: [],
		inFlight: [],
	};
}
export function resolveAutonomousLink(s: LinkState, e: LinkEvent): LinkState {
	const next = reduce(s, e);
	return next === s ? s : frozen(next);
}
function reduce(s: LinkState, e: LinkEvent): LinkState {
	const shaped = valid(e),
		chronological = shaped && time(e.now) && e.now >= s.at;
	if (s.phase === "halted" || s.phase === "failed") {
		if (
			!chronological ||
			e.type !== "RESET" ||
			!hash(e.session) ||
			s.sessions.includes(e.session) ||
			e.session === s.session ||
			!Number.isSafeInteger(e.generation) ||
			e.generation <= s.generation
		)
			return s;
		return {
			...initialAutonomousLink(),
			at: e.now,
			session: e.session,
			generation: e.generation,
			sessions: s.sessions,
			groups: s.groups,
			keys: s.keys,
		};
	}
	if (s.phase === "stopping") {
		if (
			!chronological ||
			(e.type !== "STOPPED" && e.type !== "TIMEOUT") ||
			!s.reason
		)
			return s;
		const confirmed = e.type === "STOPPED",
			failed = failure(s.reason);
		return {
			...s,
			at: e.now,
			confirmed,
			phase: failed ? "failed" : "halted",
			code: confirmed || failed ? s.reason : "UNCERTAIN",
		};
	}
	if (!shaped) return veto(s, "INVALID_SOURCE");
	if (!chronological) return veto(s, "INVALID_TIME");
	const next = { ...s, at: e.now };
	if (e.type === "FAIL")
		return veto(next, failure(e.code) ? e.code : "INVALID_SOURCE");
	if (s.phase === "idle") {
		if (
			e.type !== "OPEN" ||
			e.profile !== "LINK_LOCAL_V1" ||
			![e.session, e.routeHash, e.peerHash, e.targetHash].every(hash) ||
			!Number.isSafeInteger(e.generation) ||
			e.generation <= 0
		)
			return veto(next, "INVALID_CONFIG");
		if (
			s.generation &&
			(e.session !== s.session || e.generation !== s.generation)
		)
			return veto(next, "MISMATCH");
		if (!time(e.leaseUntil) || !time(e.watchUntil))
			return veto(next, "INVALID_TIME");
		if (e.leaseUntil <= e.now || e.watchUntil <= e.now)
			return veto(next, "EXPIRED");
		if (!autonomousWatch(e.now, e.watchUntil))
			return veto(next, "INVALID_CONFIG");
		return {
			...next,
			phase: "ready",
			code: "READY",
			session: e.session,
			generation: e.generation,
			profile: e.profile,
			routeHash: e.routeHash,
			peerHash: e.peerHash,
			targetHash: e.targetHash,
			leaseUntil: e.leaseUntil,
			watchUntil: e.watchUntil,
			sessions: [...s.sessions, e.session],
		};
	}
	switch (e.type) {
		case "STOP":
		case "RATE_LIMIT":
		case "BUDGET":
		case "WATCH_LOST":
		case "INCOMPLETE":
		case "UNCERTAIN":
			return veto(next, e.type);
	}
	if (e.now >= s.leaseUntil || e.now >= s.watchUntil)
		return veto(next, "EXPIRED");
	switch (e.type) {
		case "RESERVE": {
			if (!hash(e.groupHash) || !vector(e.keys))
				return veto(next, "INVALID_SOURCE");
			if (
				s.pending ||
				s.available.length > 0 ||
				s.groups.includes(e.groupHash) ||
				e.keys.some((k) => s.keys.includes(k))
			)
				return veto(next, "MISMATCH");
			// Burn the vector before ACK: lost acknowledgements never authorize a retry.
			return {
				...next,
				phase: "reserving",
				code: "RESERVING",
				pending: { groupHash: e.groupHash, keys: [...e.keys] },
				groups: [...s.groups, e.groupHash],
				keys: [...s.keys, ...e.keys],
			};
		}
		case "RESERVED":
			if (!s.pending || e.groupHash !== s.pending.groupHash)
				return veto(next, "MISMATCH");
			return {
				...next,
				phase: "ready",
				code: "RESERVED",
				pending: null,
				available: [...s.available, ...s.pending.keys],
			};
		case "READ":
			if (!s.available.includes(e.keyHash)) return veto(next, "MISMATCH");
			return {
				...next,
				code: "READ",
				available: s.available.filter((k) => k !== e.keyHash),
				inFlight: [...s.inFlight, e.keyHash],
			};
		case "RECEIVED":
			if (!s.inFlight.includes(e.keyHash)) return veto(next, "MISMATCH");
			return {
				...next,
				code: "RECEIVED",
				inFlight: s.inFlight.filter((k) => k !== e.keyHash),
			};
		default:
			return veto(next, "MISMATCH");
	}
}
