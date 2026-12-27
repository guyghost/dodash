import type {
	AutonomousQualificationBinding as Binding,
	AutonomousQualificationEvent as Event,
	AutonomousQualificationFailure as Failure,
	AutonomousQualificationState as State,
} from "./paper-stop-autonomous-qualification.types.js";

export type * from "./paper-stop-autonomous-qualification.types.js";
export const autonomousQualificationOwner = "SIM-P2.1z4-v1";
export const autonomousQualificationImage =
	"sha256:76f0ba6d86be08f5d80e837bb1e1fb140c78bf381470ef2b1e45588830a3bdaa";
const empty = "0".repeat(64);
const hash = (v: unknown): v is string =>
	typeof v === "string" && v !== empty && /^[a-f0-9]{64}$/.test(v);
const time = (v: unknown): v is number =>
	typeof v === "number" &&
	Number.isSafeInteger(v) &&
	v >= 0 &&
	v <= 8640000000000000;
const kinds = [
	"CANDIDATE",
	"PUBLISH",
	"CANDIDATE",
	"PUBLISH",
	"BOOK",
	"BOOK",
	"CANDIDATE",
	"PUBLISH",
] as const;
const failures: readonly Failure[] = [
	"INVALID_CONFIG",
	"INVALID_TIME",
	"INVALID_PROOF",
	"MISMATCH",
	"SHUTDOWN_FAILED",
	"EXPIRED",
];
type Action<K extends Event["type"]> = Extract<Event, { type: K }>;
const fields: Record<Event["type"], readonly string[]> = {
	TICK: ["probeAt", "scheduledTime", "version", "image", "owner"],
	START: ["alarmAt", "running"],
	READY: ["attempts", "status", "bytes"],
	RESERVE: [
		"seq",
		"kind",
		"generation",
		"revision",
		"parentHash",
		"requestHash",
	],
	ACK: ["seq", "requestHash", "responseHash", "bookHash", "sale"],
	RESUME: ["owner", "probeAt", "version", "root", "generation", "bookHash"],
	STOP: ["owner", "probeAt", "version", "root"],
	CLOSED: ["running", "inFlight", "alarmAt"],
	WATCH_LOST: [],
	UNCERTAIN: [],
	ALARM: [],
	FAIL: ["code"],
	RESET: [],
};
function exact(e: Event) {
	if (
		typeof e !== "object" ||
		Array.isArray(e) ||
		(Object.getPrototypeOf(e) !== Object.prototype &&
			Object.getPrototypeOf(e) !== null) ||
		typeof e.type !== "string" ||
		!Object.hasOwn(fields, e.type)
	)
		return false;
	const keys = Reflect.ownKeys(e);
	if (!Object.hasOwn(e, "type") || !Object.hasOwn(e, "at")) return false;
	if (e.type === "STOP" && keys.length === 2) return true;
	const extra = fields[e.type];
	return (
		keys.length === extra.length + 2 && extra.every((k) => Object.hasOwn(e, k))
	);
}
export function inspectAutonomousQualificationTick(
	probeAt: unknown,
	scheduledTime: number,
	now: number,
) {
	return time(probeAt) &&
		probeAt >= Date.UTC(2026, 11, 27) &&
		probeAt < Date.UTC(2026, 11, 31) &&
		probeAt % 60000 === 0 &&
		time(scheduledTime) &&
		scheduledTime >= probeAt &&
		time(now) &&
		now >= scheduledTime &&
		now < probeAt + 60000
		? "ADMIT"
		: "REFUSED";
}
export function initialAutonomousQualification(): State {
	return Object.freeze({
		phase: "idle",
		code: "IDLE",
		at: 0,
		probeAt: 0,
		owner: "",
		run: "",
		version: "",
		image: "",
		startedAt: 0,
		seq: 0,
		generation: 1,
		revision: 0,
		bookHash: empty,
		sales: 0,
		pending: null,
		candidateHash: null,
		checkpointRoot: null,
		stopRoot: null,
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
const fail = (s: State, code: Failure = "INVALID_PROOF") =>
	change(s, "failed", code, { pending: null });
function tick(s: State, e: Action<"TICK">) {
	const { probeAt, scheduledTime, at, version, owner, image } = e;
	if (
		inspectAutonomousQualificationTick(probeAt, scheduledTime, at) !== "ADMIT"
	)
		return change(s, "idle", "REFUSED");
	if (
		owner !== autonomousQualificationOwner ||
		image !== autonomousQualificationImage ||
		typeof version !== "string" ||
		!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
			version,
		)
	)
		return fail(s, "INVALID_CONFIG");
	return change(s, "reserved", "RESERVED", {
		probeAt,
		owner,
		run: owner,
		image,
		version,
	});
}
// La racine du journal n'est pas celle du livre. L'adaptateur compare la racine à la tête SQL avant chaque transition supervisée.
function bound(s: State, e: Binding) {
	return (
		e.owner === s.owner &&
		e.probeAt === s.probeAt &&
		e.version === s.version &&
		hash(e.root)
	);
}
function reserve(s: State, e: Action<"RESERVE">) {
	if (s.phase !== "running") return fail(s);
	const { seq, kind, generation, revision, parentHash, requestHash } = e;
	if (
		seq !== s.seq + 1 ||
		kind !== kinds[s.seq] ||
		generation !== s.generation ||
		revision !== s.revision + Number(kind !== "BOOK") ||
		parentHash !== s.bookHash ||
		!hash(requestHash)
	)
		return fail(s, "MISMATCH");
	return change(s, "pending", "PENDING", {
		pending: Object.freeze({
			seq,
			kind,
			generation,
			revision,
			parentHash,
			requestHash,
		}),
	});
}
function acknowledge(s: State, e: Action<"ACK">, reservedAt: number) {
	const p = s.pending;
	if (s.phase !== "pending" || !p) return fail(s);
	const candidate = p.kind === "CANDIDATE",
		publication = p.kind === "PUBLISH";
	if (e.at >= reservedAt + (candidate ? 50000 : 2000))
		return fail(s, "EXPIRED");
	const { seq, requestHash, responseHash, bookHash, sale } = e;
	if (
		seq !== p.seq ||
		requestHash !== p.requestHash ||
		!hash(responseHash) ||
		responseHash === requestHash ||
		!hash(bookHash) ||
		sale !== (seq === 6) ||
		(seq === 5) !== (bookHash === s.bookHash) ||
		(publication && bookHash !== s.candidateHash)
	)
		return fail(s, "MISMATCH");
	// Calcul sans publication : conserver le parent du moteur. Seules PUBLISH et la vente avancent sa génération.
	const patch = {
		seq,
		pending: null,
		generation: s.generation + Number(publication || sale),
		bookHash: candidate ? s.bookHash : bookHash,
		candidateHash: candidate ? bookHash : null,
		revision: publication ? p.revision : s.revision,
		sales: s.sales + Number(sale),
	};
	if (seq === 4) return change(s, "checkpoint", "CHECKPOINT", patch);
	if (seq === 8) return change(s, "sealed", "SEALED", patch);
	return change(s, "running", "ACK", patch);
}
export function resolveAutonomousQualification(
	previous: State,
	e: Event,
): State {
	if (["ended", "halted", "failed"].includes(previous.phase)) return previous;
	if (!e || !exact(e)) return fail(previous);
	if (e.type === "TICK" && previous.phase !== "idle") return previous;
	if (!time(e.at) || e.at < previous.at) return fail(previous, "INVALID_TIME");
	const s = { ...previous, at: e.at };
	switch (e.type) {
		case "TICK":
			return tick(s, e);
		case "RESET":
			return s.phase === "idle"
				? change(initialAutonomousQualification(), "idle", "IDLE", {
						generation: s.generation + 1,
						at: s.at,
					})
				: previous;
		case "FAIL":
			return fail(s, failures.includes(e.code) ? e.code : "INVALID_PROOF");
		case "ALARM":
		case "WATCH_LOST":
		case "UNCERTAIN":
			return change(s, "halted", e.type === "ALARM" ? "EXPIRED" : e.type, {
				pending: null,
			});
		case "STOP":
			if (s.phase !== "sealed" || !("owner" in e))
				return change(s, "halted", "STOP", { pending: null });
			if (e.at >= s.probeAt + 345000) return fail(s, "EXPIRED");
			if (!e.root || !bound(s, e) || e.root === s.checkpointRoot)
				return fail(s, "MISMATCH");
			return change(s, "stopping", "STOPPING", { stopRoot: e.root });
		case "CLOSED":
			if (s.phase !== "stopping") return fail(s);
			if (e.at >= s.probeAt + 345000) return fail(s, "EXPIRED");
			if (e.running !== false || e.inFlight !== false || e.alarmAt !== null)
				return fail(s, "SHUTDOWN_FAILED");
			return change(s, "ended", "RECORDED");
		case "START":
			if (s.phase !== "reserved") return fail(s);
			if (e.at >= s.probeAt + 90000) return fail(s, "EXPIRED");
			if (e.alarmAt !== s.probeAt + 360000 || e.running !== false)
				return fail(s);
			return change(s, "starting", "STARTING", { startedAt: e.at });
		case "READY":
			if (s.phase !== "starting") return fail(s);
			if (e.at >= s.startedAt + 30000) return fail(s, "EXPIRED");
			if (
				!Number.isSafeInteger(e.attempts) ||
				e.attempts < 1 ||
				e.attempts > 30 ||
				e.status !== 403 ||
				e.bytes !== 0
			)
				return fail(s);
			return change(s, "running", "READY");
		case "RESERVE":
		case "ACK":
		case "RESUME":
			if (s.phase === "idle") return fail(s);
			if (e.at >= s.probeAt + 300000) return fail(s, "EXPIRED");
			if (e.type === "RESERVE") return reserve(s, e);
			if (e.type === "ACK") return acknowledge(s, e, previous.at);
			if (s.phase !== "checkpoint") return fail(s);
			if (
				!bound(s, e) ||
				e.generation !== s.generation ||
				e.bookHash !== s.bookHash
			)
				return fail(s, "MISMATCH");
			return change(s, "running", "RESUMED", { checkpointRoot: e.root });
		default:
			return fail(s);
	}
}
