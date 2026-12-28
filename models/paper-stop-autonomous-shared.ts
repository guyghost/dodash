import type {
	AutonomousSharedProbeEvent as Event,
	AutonomousSharedProbeFailure as Failure,
	AutonomousSharedProbeResult as Result,
	AutonomousSharedProbeState as State,
} from "./paper-stop-autonomous-shared.types.js";

export type * from "./paper-stop-autonomous-shared.types.js";

// Standalone probe: keep the pilot and trading graph out of the Worker entry.
export const autonomousSharedProbeOwner = "SHARED-P2.1z7-v2";
const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"];
const failures: readonly Failure[] = [
	"INVALID_CONFIG",
	"INVALID_TIME",
	"INVALID_SOURCE",
	"INVALID_JOURNAL",
	"EXPIRED",
	"MISMATCH",
];
const fields: Record<Event["type"], readonly string[]> = {
	TICK: ["probeAt", "scheduledTime", "version", "owner"],
	DISPATCH: [],
	RESULT: ["family", "productId", "sentAt", "receivedAt", "bookAt"],
	SEAL: [],
	STOP: [],
	RATE_LIMIT: [],
	BUDGET: [],
	INCOMPLETE: [],
	UNCERTAIN: [],
	FAIL: ["code"],
};
function data(e: Event, key: string) {
	const d = Object.getOwnPropertyDescriptor(e, key);
	return d?.enumerable && "value" in d;
}
function exact(e: Event) {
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
	const extra = fields[e.type];
	return (
		data(e, "at") &&
		Reflect.ownKeys(e).length === 2 + extra.length &&
		extra.every((k) => data(e, k))
	);
}
const time = (v: unknown): v is number =>
	typeof v === "number" &&
	Number.isSafeInteger(v) &&
	v >= 0 &&
	v <= 8640000000000000;
export function validSharedProbeAt(d: unknown): d is number {
	return (
		time(d) &&
		d >= Date.UTC(2026, 11, 28) &&
		d < Date.UTC(2026, 11, 31) &&
		d % 300000 === 0 &&
		d % 86400000 >= 600000
	);
}
const slotForClose = (d: number) => d + 60000;
export function sharedProbeSchedule(d: unknown) {
	if (!validSharedProbeAt(d)) return null;
	const wakeAt = d - 60000,
		wake = new Date(wakeAt);
	return Object.freeze({
		wakeAt,
		cron: `${wake.getUTCMinutes()} ${wake.getUTCHours()} ${wake.getUTCDate()} 12 *`,
		latestTickAt: d + 45000,
		slotAt: slotForClose(d),
	});
}
export function initialAutonomousSharedProbe(): State {
	return Object.freeze({
		phase: "idle",
		code: "IDLE",
		at: 0,
		probeAt: 0,
		version: "",
		owner: "",
		dispatchedAt: 0,
		results: Object.freeze([]),
	});
}
function fail(s: State, code: Failure): State {
	return Object.freeze({ ...s, phase: "failed", code });
}
function record(s: State, e: Result): State {
	const { family, productId, sentAt, receivedAt, bookAt } = e,
		slot = slotForClose(s.probeAt);
	if ((family !== "L2" && family !== "CANDLE") || !products.includes(productId))
		return fail(s, "INVALID_SOURCE");
	if (s.results.some((r) => r.family === family && r.productId === productId))
		return fail(s, "MISMATCH");
	if (
		!time(sentAt) ||
		!time(receivedAt) ||
		sentAt < s.dispatchedAt ||
		receivedAt < sentAt ||
		receivedAt > e.at
	)
		return fail(s, "INVALID_TIME");
	if (
		sentAt > slot + 500 ||
		receivedAt > (family === "L2" ? slot + 2000 : sentAt + 30000)
	)
		return fail(s, "EXPIRED");
	if (
		family === "L2"
			? !time(bookAt) || bookAt > receivedAt || receivedAt - bookAt > 2000
			: bookAt !== null
	)
		return fail(s, "INVALID_SOURCE");
	return Object.freeze({
		...s,
		results: Object.freeze([...s.results, Object.freeze({ ...e })]),
	});
}
export function resolveAutonomousSharedProbe(state: State, e: Event): State {
	if (
		state.phase === "ended" ||
		state.phase === "halted" ||
		state.phase === "failed"
	)
		return state;
	if (!exact(e)) return fail(state, "INVALID_SOURCE");
	if (!time(e.at) || e.at < state.at) return fail(state, "INVALID_TIME");
	const s = { ...state, at: e.at };
	switch (e.type) {
		case "STOP":
		case "RATE_LIMIT":
		case "INCOMPLETE":
		case "BUDGET":
		case "UNCERTAIN":
			return Object.freeze({ ...s, phase: "halted", code: e.type });
		case "FAIL":
			return fail(s, failures.includes(e.code) ? e.code : "INVALID_SOURCE");
		case "TICK": {
			if (s.phase !== "idle") return fail(s, "MISMATCH");
			const { probeAt, scheduledTime, version, owner } = e;
			if (
				owner !== autonomousSharedProbeOwner ||
				typeof version !== "string" ||
				!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
					version,
				)
			)
				return fail(s, "INVALID_CONFIG");
			const schedule = sharedProbeSchedule(probeAt);
			if (
				!schedule ||
				!time(scheduledTime) ||
				scheduledTime < schedule.wakeAt ||
				scheduledTime >= probeAt ||
				scheduledTime > e.at
			)
				return fail(s, "INVALID_TIME");
			if (e.at > schedule.latestTickAt) return fail(s, "EXPIRED");
			return Object.freeze({
				...s,
				phase: "reserved",
				code: "RESERVED",
				probeAt,
				version,
				owner,
			});
		}
		case "DISPATCH": {
			if (s.phase !== "reserved") return fail(s, "MISMATCH");
			const slot = slotForClose(s.probeAt);
			if (e.at < slot) return fail(s, "INVALID_TIME");
			if (e.at > slot + 500) return fail(s, "EXPIRED");
			return Object.freeze({
				...s,
				phase: "reading",
				code: "READING",
				dispatchedAt: e.at,
			});
		}
		case "RESULT":
			return s.phase === "reading" ? record(s, e) : fail(s, "MISMATCH");
		case "SEAL":
			return s.phase === "reading" && s.results.length === 8
				? Object.freeze({ ...s, phase: "ended", code: "RECORDED" })
				: fail(s, "MISMATCH");
	}
}
