import type {
	PaperStopAutonomousEvent as Event,
	PaperStopAutonomousState as State,
} from "./paper-stop-autonomous.types.js";
import {
	autonomousCalendar,
	autonomousLease,
	autonomousWatch,
	continuousStart,
	dayMs,
	autonomousHash as digest,
	autonomousId as id,
	preparePaperStopAutonomous,
	autonomousTime as time,
} from "./paper-stop-autonomous-admission.js";
import {
	attempt,
	publish,
	receive,
	reserve,
} from "./paper-stop-autonomous-market.js";
import {
	complete,
	expired,
	fail,
	finished,
	halt,
	movable,
	terminal,
	update,
} from "./paper-stop-autonomous-schedule.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";
import { sameJson } from "./paper-stop-market-relay.book.js";

export type * from "./paper-stop-autonomous.types.js";
export type {
	AutonomousEvidence,
	AutonomousManifest,
	AutonomousReceipt,
} from "./paper-stop-autonomous-admission.js";
export {
	autonomousCalendar,
	autonomousGates,
	autonomousPolicy,
	preparePaperStopAutonomous,
} from "./paper-stop-autonomous-admission.js";
export { inspectPaperStopAutonomous } from "./paper-stop-autonomous-schedule.js";

const empty = "0".repeat(64);
export function initialPaperStopAutonomous(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		run: "",
		mode: null,
		simulated: false,
		owner: null,
		hash: "",
		bookHash: empty,
		generation: 0,
		revision: 0,
		publishedAt: null,
		startAt: 0,
		endAt: 0,
		closeAt: 0,
		dueAt: null,
		nextAt: null,
		leaseUntil: 0,
		watchUntil: 0,
		lastAt: 0,
		token: null,
		candidateHash: null,
		computingAt: null,
		deliveredAt: null,
		positions: Object.freeze(
			Object.fromEntries(grid.products.map((id) => [id, null])),
		),
		inFlight: Object.freeze([]),
		summary: Object.freeze({
			candles: 0,
			rows: 0,
			books: 0,
			shared: 0,
			sales: 0,
			decisions: 0,
			publications: 0,
			rejected: 0,
		}),
		late: null,
		segment: 0,
		dailyBooks: 0,
		bookDay: 0,
	});
}
function start(s: State, e: Extract<Event, { type: "SIMULATE" | "ARM" }>) {
	if (s.status !== "idle") return fail(s);
	const simulated = e.type === "SIMULATE";
	if (
		!simulated &&
		(e.authenticated !== true ||
			preparePaperStopAutonomous(e.manifest, e.evidence, e.now) !== "READY")
	)
		return fail(s, "INVALID_CONFIG");
	const config = simulated ? e : e.manifest,
		{ run, mode, owner, hash, watchUntil, leaseUntil } = config,
		startAt =
			config.startAt ?? (mode === "DAY" ? grid.startAt : continuousStart),
		endAt = startAt + dayMs;
	if (
		!id(run) ||
		!id(owner) ||
		!digest(hash) ||
		(mode === "EARLY"
			? simulated &&
				(run !== "SIM-EARLY-20261230-v1" ||
					startAt !== Date.UTC(2026, 11, 30) ||
					Object.hasOwn(e, "qualifiedAt"))
			: !autonomousCalendar(mode, startAt)) ||
		(simulated && !run.startsWith("SIM-")) ||
		e.now > startAt + grid.intervalMs + grid.wakeDelayMs ||
		!autonomousWatch(e.now, watchUntil) ||
		!autonomousLease(mode, e.now, endAt, leaseUntil)
	)
		return fail(s, "INVALID_CONFIG");
	return update(s, simulated ? "SIMULATED" : "ARMED", {
		status: "waiting",
		...(!simulated && mode === "EARLY"
			? { qualifiedAt: e.manifest.qualifiedAt! }
			: {}),
		simulated,
		owner,
		hash,
		run,
		mode,
		generation: 1,
		startAt,
		endAt,
		closeAt: startAt + grid.intervalMs,
		leaseUntil,
		watchUntil,
		segment: 1,
		bookDay: Math.floor(startAt / dayMs),
	});
}
function renew(s: State, e: Extract<Event, { type: "RENEW" }>) {
	const endAt = s.endAt + dayMs;
	if (
		s.mode !== "CONTINUOUS" ||
		s.status !== "watching" ||
		!finished(s) ||
		s.inFlight.length ||
		e.now >= s.closeAt + grid.wakeDelayMs
	)
		return fail(s);
	if (e.reconciled !== true || e.hash !== s.bookHash)
		return fail(s, "MISMATCH");
	if (e.budget !== true) return halt(s, "BUDGET");
	// Une simulation n'émet aucune capacité réutilisable sur cible.
	const p = e.proof;
	if (
		!s.simulated &&
		(p?.origin !== "PRIVATE_VERIFIED" ||
			p.run !== s.run ||
			p.owner !== s.owner ||
			p.manifestHash !== s.hash ||
			p.bookHash !== s.bookHash ||
			p.segment !== s.segment + 1 ||
			p.leaseUntil !== e.leaseUntil ||
			!time(p.verifiedAt) ||
			p.verifiedAt < (s.publishedAt ?? Infinity) ||
			p.verifiedAt > e.now ||
			!digest(p.replayHash) ||
			!digest(p.budgetHash) ||
			!digest(p.rotationHash) ||
			new Set([p.replayHash, p.budgetHash, p.rotationHash]).size !== 3 ||
			!Array.isArray(p.reservations) ||
			!autonomousCalendar("CONTINUOUS", s.endAt, p.reservations))
	)
		return fail(s, "INVALID_CONFIG");
	if (
		!autonomousLease(s.mode, e.now, endAt, e.leaseUntil) ||
		e.leaseUntil <= s.leaseUntil ||
		e.leaseUntil <= endAt + 110000
	)
		return fail(s, "EXPIRED");
	return update(s, "RENEWED", {
		segment: s.segment + 1,
		endAt,
		leaseUntil: e.leaseUntil,
	});
}
function active(s: State, e: Extract<Event, { owner: string }>, prior: number) {
	if (e.owner !== s.owner) return fail(s);
	switch (e.type) {
		case "RESERVE":
		case "RESERVE_L2":
			return reserve(s, e);
		case "GRID_VERIFIED": {
			if (
				s.status !== "collecting" ||
				e.revision !== s.revision + 1 ||
				s.inFlight.some((a) => a.family === "CANDLE") ||
				!digest(e.hash)
			)
				return fail(s, "INVALID_SOURCE");
			const token = Object.freeze({
				run: s.run,
				owner: e.owner,
				revision: e.revision,
				closeAt: s.closeAt,
				generation: s.late?.generation ?? s.generation,
				parentHash: s.late?.parentHash ?? s.bookHash,
				gridHash: e.hash,
			});
			return update(s, "COMPUTING", {
				status: "computing",
				computingAt: e.now,
				token,
			});
		}
		case "CANDIDATE":
			if (
				s.status !== "computing" ||
				!s.token ||
				!sameJson(s.token, e.token) ||
				!digest(e.hash)
			)
				return fail(s, "INVALID_STEP");
			if (
				!time(e.deliveredAt) ||
				s.computingAt === null ||
				e.deliveredAt < s.computingAt ||
				e.deliveredAt > e.now
			)
				return fail(s, "INVALID_TIME");
			return update(s, "READY", {
				status: "ready",
				candidateHash: e.hash,
				deliveredAt: e.deliveredAt,
			});
		case "PUBLISH":
			if (!s.token || !sameJson(e.token, s.token))
				return fail(s, "INVALID_STEP");
			return publish(s, e, prior);
		case "RENEW":
			return renew(s, e);
		case "FINISH":
			if (
				s.status !== "watching" ||
				!finished(s) ||
				s.inFlight.length ||
				s.summary.decisions !== grid.maxCandlePosts * s.segment
			)
				return fail(s);
			return update(s, "VERIFYING", { status: "verifying" });
		case "RECONCILED":
			if (
				s.status !== "verifying" ||
				e.hash !== s.bookHash ||
				e.verified !== true
			)
				return fail(s, "MISMATCH");
			return complete(s);
		default:
			return fail(s);
	}
}
export function resolvePaperStopAutonomous(state: State, e: Event): State {
	if (terminal(state)) return state;
	if (!time(e.now) || e.now < state.lastAt) return fail(state, "INVALID_TIME");
	const s = { ...state, lastAt: e.now };
	switch (e.type) {
		case "STOP":
		case "RATE_LIMIT":
			return halt(s, e.type);
		case "HALT":
			return [
				"STOP",
				"RATE_LIMIT",
				"BUDGET",
				"INCOMPLETE",
				"INSUFFICIENT_DEPTH",
				"UNSUPPORTED_BOOK",
				"CONFLICT",
				"WATCH_LOST",
				"UNCERTAIN",
			].includes(e.code)
				? halt(s, e.code)
				: fail(s);
		case "FAIL":
			return [
				"INVALID_CONFIG",
				"INVALID_TIME",
				"INVALID_SOURCE",
				"INVALID_JOURNAL",
				"INVALID_STEP",
				"INVALID_SETTLEMENT",
				"EXPIRED",
				"MISMATCH",
			].includes(e.code)
				? fail(s, e.code)
				: fail(s);
		case "RESET":
			return state.status === "idle" ? initialPaperStopAutonomous() : fail(s);
		case "ARM":
		case "SIMULATE":
			return start(s, e);
		case "RECOVER":
			if (
				!movable(s) ||
				s.inFlight.length ||
				s.dueAt === null ||
				e.now >= s.dueAt ||
				e.verified !== true ||
				!id(e.owner) ||
				e.owner === s.owner
			)
				return halt(s, "UNCERTAIN");
			return update(s, "RECOVERED", {
				owner: e.owner,
				generation: s.generation + 1,
			});
	}
	if (s.status === "idle") return fail(s);
	if (e.type === "BOOK" || e.type === "MISS" || e.type === "RESULT") {
		if (e.owner !== s.owner) return fail(s);
		const a = attempt(s, e);
		return expired(s, e.now, a) ?? receive(s, e, a);
	}
	const veto = expired(s, e.now);
	if (veto) return veto;
	if (e.type === "WATCH")
		return autonomousWatch(e.now, e.watchUntil) && e.watchUntil > s.watchUntil
			? update(s, "WATCH", { watchUntil: e.watchUntil })
			: halt(s, "WATCH_LOST");
	return "owner" in e ? active(s, e, state.lastAt) : fail(s);
}
