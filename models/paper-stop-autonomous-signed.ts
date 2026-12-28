import {
	initialPaperStopAutonomous,
	inspectPaperStopAutonomous,
	preparePaperStopAutonomous,
} from "./paper-stop-autonomous.js";
import {
	autonomousId,
	autonomousPolicy,
	dayMs,
	autonomousHash as hash,
	autonomousTime as time,
} from "./paper-stop-autonomous-admission.js";
import { planAutonomousEarly } from "./paper-stop-autonomous-early.js";
import {
	autonomousBudgetSnapshot,
	autonomousSharedProfile,
	snapshotAutonomousAllocation,
} from "./paper-stop-autonomous-egress.js";
import {
	initialPaperStopAutonomousRelease,
	resolvePaperStopAutonomousRelease as releaseStep,
} from "./paper-stop-autonomous-release.js";
import { update } from "./paper-stop-autonomous-schedule.js";
import type {
	AutonomousSignedDayEvent as Event,
	AutonomousSignedDayFailure as Failure,
	AutonomousSignedDayHalt as Halt,
	AutonomousSignedDayHead as Head,
	AutonomousSignedDayState as State,
} from "./paper-stop-autonomous-signed.types.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";
import { sameJson } from "./paper-stop-market-relay.book.js";

export type * from "./paper-stop-autonomous-signed.types.js";

const failures: readonly Failure[] = [
	"INVALID_CONFIG",
	"INVALID_TIME",
	"INVALID_JOURNAL",
	"MISMATCH",
	"EXPIRED",
];
const halts: readonly Halt[] = [
	"UNCERTAIN",
	"WATCH_LOST",
	"RATE_LIMIT",
	"BUDGET",
	"INCOMPLETE",
	"CONFLICT",
];
const proof = ["head", "confirmed"];
const fields: Record<Event["type"], readonly string[]> = {
	INSPECTED: ["release", "dossier", "allocation"],
	CONFIRMED: proof,
	RECOVERED: proof,
	FINISHED: proof,
	CLOSED: [...proof, "closed", "alarm"],
	STOP: [],
	HALT: ["code"],
	FAIL: ["code"],
	RESET: ["generation"],
};
export function initialAutonomousSignedDay(): State {
	return Object.freeze({
		phase: "idle",
		code: "IDLE",
		at: 0,
		generation: 1,
		economicGeneration: 0,
		owner: "",
		owners: Object.freeze([]),
		consumed: Object.freeze([]),
		run: "",
		hash: "",
		workerVersion: "",
		configHash: "",
		transportHash: "",
		budgetHash: "",
		seq: 0,
		root: "",
		bookHash: "",
		publishedAt: null,
		watchUntil: 0,
		leaseUntil: 0,
		validUntil: 0,
		summary: null,
	});
}
const fail = (s: State, code: Failure = "MISMATCH"): State => ({
	...s,
	phase: "failed",
	code,
});
// Only the private adapter can authenticate the bytes and consume a fresh
// challenge. Re-run the last inspection, not just its diagnostic verdict.
function inspect(s: State, e: Extract<Event, { type: "INSPECTED" }>): State {
	const { release: r, dossier: d, allocation: a, now } = e;
	if (
		s.phase !== "idle" ||
		!r ||
		!d ||
		r.generation !== s.generation ||
		r.lastAt !== now ||
		r.status !== "dormant" ||
		r.code !== "VERIFIED" ||
		!r.candidate ||
		!r.stage ||
		!Array.isArray(r.consumed) ||
		r.consumed.at(-1) !== d.challenge ||
		!r.consumed.every(hash) ||
		new Set(r.consumed).size !== r.consumed.length ||
		s.consumed.includes(d.challenge)
	)
		return fail(s, "INVALID_CONFIG");
	if (r.validUntil === null || !time(r.validUntil) || now >= r.validUntil)
		return fail(s, "EXPIRED");
	const { manifest: m, evidence } = d;
	const replay = releaseStep(
		{ ...r, consumed: r.consumed.slice(0, -1) },
		{ type: "INSPECT", now, generation: s.generation, proof: d },
	);
	const candidate = releaseStep(initialPaperStopAutonomousRelease(), {
		type: "PREPARE",
		generation: 1,
		now,
		candidate: r.candidate,
	});
	const stage = r.stage;
	if (
		!sameJson(r, replay) ||
		candidate.status !== "checking" ||
		preparePaperStopAutonomous(m, evidence, now) !== "READY" ||
		stage.codeHash !== m.codeHash ||
		stage.image !== m.image ||
		stage.configHash !== d.configHash ||
		![stage.rollbackHash, stage.buildHash, stage.testsHash].every(hash) ||
		!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
			m.workerVersion,
		)
	)
		return fail(s);
	const pin = m.mode === "EARLY" ? { qualifiedAt: m.qualifiedAt! } : {};
	const allocation = snapshotAutonomousAllocation(a);
	if (
		!allocation ||
		!sameJson(allocation, {
			...autonomousSharedProfile,
			...pin,
			transportHash: a.transportHash,
			verified: true,
			costsKnown: true,
			validFrom: a.validFrom,
			validUntil: a.validUntil,
			leaseUntil: m.leaseUntil,
		}) ||
		!hash(a.transportHash) ||
		!time(a.validFrom) ||
		a.validFrom > now ||
		!time(a.validUntil) ||
		a.validUntil < m.leaseUntil
	)
		return fail(s, "INVALID_CONFIG");
	return {
		...s,
		...pin,
		phase: "pending",
		code: "INSPECTED",
		owner: m.owner,
		run: m.run,
		hash: m.hash,
		configHash: d.configHash,
		workerVersion: m.workerVersion,
		budgetHash: d.justifications.BUDGET!,
		transportHash: a.transportHash,
		watchUntil: m.watchUntil,
		leaseUntil: m.leaseUntil,
		validUntil: r.validUntil,
		consumed: Object.freeze([...new Set([...s.consumed, ...r.consumed])]),
	};
}
function advance(s: State, e: Extract<Event, { head: unknown }>): State {
	const { head: h, now, type } = e;
	if (
		!s.hash ||
		e.confirmed !== true ||
		!autonomousBudgetSnapshot(h, ["seq", "root", "owner", "state"]) ||
		!Number.isSafeInteger(h.seq) ||
		h.seq <= s.seq ||
		!hash(h.root) ||
		h.root === s.root ||
		!h.state
	)
		return fail(s, "INVALID_JOURNAL");
	const plan =
		s.qualifiedAt === undefined ? null : planAutonomousEarly(s.qualifiedAt, []);
	if (plan === "BLOCKED") return fail(s);
	const { startAt, endAt } = plan ?? grid;
	const mode = plan ? "EARLY" : "DAY";
	const x = h.state,
		t = x.summary;
	if (!time(x.lastAt) || x.lastAt > now || x.lastAt < s.at)
		return fail(s, "INVALID_TIME");
	if (now >= s.leaseUntil || now >= x.watchUntil) return fail(s, "EXPIRED");
	if (
		x.simulated !== false ||
		x.run !== s.run ||
		x.hash !== s.hash ||
		x.mode !== mode ||
		x.qualifiedAt !== s.qualifiedAt ||
		x.startAt !== startAt ||
		x.endAt !== endAt ||
		x.segment !== 1 ||
		x.leaseUntil !== s.leaseUntil ||
		x.watchUntil < s.watchUntil ||
		x.watchUntil > x.lastAt + autonomousPolicy.watchMs ||
		!time(x.watchUntil) ||
		h.owner !== (x.owner ?? "") ||
		x.inFlight.length ||
		x.token !== null ||
		x.computingAt !== null ||
		x.candidateHash !== null ||
		x.deliveredAt !== null
	)
		return fail(s);
	if (
		!autonomousBudgetSnapshot(
			t,
			Object.keys(initialPaperStopAutonomous().summary),
		) ||
		!Object.values(t).every(time) ||
		t.shared > t.books ||
		t.rejected > t.publications ||
		t.rejected > t.sales ||
		x.dailyBooks !== t.books
	)
		return fail(s);
	const verdict = inspectPaperStopAutonomous(x, now);
	if (!["WAITING", "HEALTHY", "COMPLETE"].includes(verdict))
		return fail(s, "INVALID_JOURNAL");
	const next = {
		...s,
		seq: h.seq,
		root: h.root,
		owner: h.owner,
		economicGeneration: x.generation,
		bookHash: x.bookHash,
		publishedAt: x.publishedAt,
		watchUntil: x.watchUntil,
		summary: Object.freeze({ ...t }),
	};
	if (type === "CONFIRMED") {
		if (now >= s.validUntil) return fail(s, "EXPIRED");
		const expected = update(initialPaperStopAutonomous(), "ARMED", {
			status: "waiting",
			mode,
			...(plan ? { qualifiedAt: plan.qualifiedAt } : {}),
			owner: s.owner,
			run: s.run,
			hash: s.hash,
			generation: 1,
			startAt,
			endAt,
			closeAt: startAt + grid.intervalMs,
			lastAt: x.lastAt,
			watchUntil: s.watchUntil,
			leaseUntil: s.leaseUntil,
			segment: 1,
			bookDay: Math.floor(startAt / dayMs),
		});
		if (s.phase !== "pending" || h.seq !== 1 || !sameJson(x, expected))
			return fail(s);
		return {
			...next,
			phase: "running",
			code: type,
			owners: Object.freeze([h.owner]),
		};
	}
	// Every publication, confirmed sale and owner transfer advances the economic
	// generation, independently of the release generation used for inspection.
	const transfers = s.owners.length + Number(type === "RECOVERED");
	if (
		!s.summary ||
		t.shared < s.summary.shared ||
		t.rejected < s.summary.rejected ||
		t.sales < s.summary.sales ||
		t.sales > t.books ||
		t.books < s.summary.books ||
		t.books > grid.maxL2Reads ||
		x.revision < s.summary.publications ||
		x.generation !== transfers + x.revision + t.sales ||
		t.candles !== t.decisions ||
		t.rows !==
			(x.revision
				? grid.products.length * (grid.warmup + 1 + 2 * (x.revision - 1))
				: 0)
	)
		return fail(s);
	if (
		x.revision === 0
			? x.publishedAt !== null || t.books !== 0
			: x.publishedAt === null ||
				!time(x.publishedAt) ||
				x.publishedAt < x.closeAt - grid.intervalMs + grid.wakeDelayMs ||
				x.publishedAt >=
					x.closeAt - grid.intervalMs + autonomousPolicy.publishMs ||
				x.publishedAt > x.lastAt
	)
		return fail(s);
	if (
		x.revision === s.summary.publications &&
		(x.publishedAt !== s.publishedAt ||
			(t.sales === s.summary.sales && x.bookHash !== s.bookHash))
	)
		return fail(s);
	if (type === "RECOVERED") {
		if (
			s.phase !== "running" ||
			x.code !== "RECOVERED" ||
			x.status !== (x.revision === 0 ? "waiting" : "watching") ||
			!autonomousId(h.owner) ||
			s.owners.includes(h.owner) ||
			x.dueAt === null ||
			now >= x.dueAt
		)
			return fail(s);
		return {
			...next,
			code: type,
			owners: Object.freeze([...s.owners, h.owner]),
		};
	}
	if (x.revision !== grid.count || x.late !== null) return fail(s);
	if (type === "FINISHED")
		return s.phase === "running" &&
			h.owner === s.owner &&
			x.status === "verifying" &&
			x.code === "VERIFYING"
			? { ...next, phase: "verifying", code: type }
			: fail(s);
	if (
		type !== "CLOSED" ||
		s.phase !== "verifying" ||
		e.alarm !== null ||
		e.closed !== true ||
		verdict !== "COMPLETE" ||
		x.owner !== null ||
		h.owner !== "" ||
		h.seq !== s.seq + 1 ||
		x.bookHash !== s.bookHash ||
		x.watchUntil !== s.watchUntil ||
		x.nextAt !== null ||
		x.dueAt !== null ||
		!sameJson(t, s.summary)
	)
		return fail(s);
	return { ...next, phase: "ended", code: "COMPLETE" };
}
function reduce(s: State, e: Event): State {
	const terminal = ["ended", "failed", "halted"].includes(s.phase);
	try {
		const type = e && Object.getOwnPropertyDescriptor(e, "type")?.value;
		if (
			typeof type !== "string" ||
			!Object.hasOwn(fields, type) ||
			!autonomousBudgetSnapshot(e, ["type", "now", ...fields[e.type]])
		)
			return terminal ? s : fail(s, "INVALID_CONFIG");
		if (!time(e.now) || e.now < s.at)
			return terminal ? s : fail(s, "INVALID_TIME");
		if (terminal)
			return e.type === "RESET" &&
				Number.isSafeInteger(e.generation) &&
				e.generation > s.generation
				? {
						...initialAutonomousSignedDay(),
						generation: e.generation,
						at: e.now,
						consumed: s.consumed,
					}
				: s;
		const next = { ...s, at: e.now };
		switch (e.type) {
			case "STOP":
				return { ...next, phase: "halted", code: "STOP" };
			case "HALT":
				return halts.includes(e.code)
					? { ...next, phase: "halted", code: e.code }
					: fail(next, "INVALID_CONFIG");
			case "FAIL":
				return fail(
					next,
					failures.includes(e.code) ? e.code : "INVALID_CONFIG",
				);
			case "INSPECTED":
				return inspect(next, e);
			case "RESET":
				return fail(next, "INVALID_CONFIG");
			default:
				return { ...advance(s, e), at: e.now };
		}
	} catch {
		return terminal ? s : fail(s, "INVALID_JOURNAL");
	}
}
export function resolveAutonomousSignedDay(s: State, e: Event): State {
	return Object.freeze(reduce(s, e));
}

// The journal verifies ACKs and the chain. This selector only schedules a
// confirmed boundary; PREFIX means read through the *previous* head.
export function resolveEarlyReplayCut(previous: Head | null, current: Head) {
	return replayCut(previous, current, true);
}
export function resolveSignedReplayCut(previous: Head | null, current: Head) {
	return replayCut(previous, current, false);
}
function replayCut(
	previous: Head | null,
	current: Head,
	early: boolean,
): "HOLD" | "PREFIX" | "FREEZE" | "INVALID_JOURNAL" {
	function boundary(h: Head) {
		const s = h?.state;
		if (
			!s ||
			!Number.isSafeInteger(h.seq) ||
			h.seq <= 0 ||
			!hash(h.root) ||
			!autonomousId(h.owner) ||
			h.owner !== s.owner ||
			(early
				? s.mode !== "EARLY"
				: s.simulated !== false ||
					s.mode !== "DAY" ||
					s.run !== "PAPER-C-20270131-v1" ||
					s.startAt !== grid.startAt ||
					s.endAt !== grid.endAt) ||
			s.segment !== 1 ||
			!time(s.summary?.sales) ||
			!Array.isArray(s.inFlight) ||
			s.inFlight.length ||
			!["WAITING", "HEALTHY"].includes(inspectPaperStopAutonomous(s, s.lastAt))
		)
			return false;
		switch (s.code) {
			case "RECOVERED":
				return (
					s.revision < grid.count &&
					s.status === (s.revision ? "watching" : "waiting")
				);
			case "PUBLISHED":
				return (
					s.status === "watching" &&
					s.revision > 0 &&
					s.publishedAt === s.lastAt
				);
			case "VERIFYING":
				return s.status === "verifying" && s.revision === grid.count;
			default:
				return false;
		}
	}
	if (!boundary(current)) return "INVALID_JOURNAL";
	const c = current.state;
	if (previous === null)
		return c.code === "RECOVERED" ||
			(c.code === "PUBLISHED" && c.revision === 1)
			? "HOLD"
			: "INVALID_JOURNAL";
	if (
		!boundary(previous) ||
		previous.seq >= current.seq ||
		previous.root === current.root ||
		previous.owner !== current.owner
	)
		return "INVALID_JOURNAL";
	const p = previous.state;
	if (
		p.code === "VERIFYING" ||
		p.hash !== c.hash ||
		p.run !== c.run ||
		p.qualifiedAt !== c.qualifiedAt ||
		p.leaseUntil !== c.leaseUntil ||
		p.lastAt > c.lastAt ||
		p.watchUntil > c.watchUntil
	)
		return "INVALID_JOURNAL";
	if (
		c.code === "PUBLISHED" &&
		c.revision === p.revision + 1 &&
		c.bookHash !== p.bookHash &&
		c.summary.sales >= p.summary.sales &&
		c.generation - p.generation === 1 + c.summary.sales - p.summary.sales
	)
		return "PREFIX";
	if (
		p.code === "PUBLISHED" &&
		p.revision === grid.count &&
		c.code === "VERIFYING" &&
		c.generation === p.generation &&
		c.bookHash === p.bookHash &&
		c.publishedAt === p.publishedAt &&
		sameJson(c.summary, p.summary)
	)
		return "FREEZE";
	return "INVALID_JOURNAL";
}
