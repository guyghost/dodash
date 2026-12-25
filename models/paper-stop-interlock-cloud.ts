import { resolveContainerDayTick } from "./paper-stop-container.js";
import {
	initialStopInterlock,
	resolveStopInterlock,
} from "./paper-stop-interlock.js";
import type {
	StopInterlockEvent,
	StopInterlockExit,
	StopInterlockState,
} from "./paper-stop-interlock.types.js";
import { STOP_RESTORE_SOL } from "./paper-stop-restore.js";
import type { PaperStopRestoreState } from "./paper-stop-restore.types.js";
import { resolveRestoreDayWake } from "./paper-stop-restore-wake.js";

export function resolveInterlockTick(
	configured: unknown,
	scheduledTime: number,
	now: number,
) {
	return resolveContainerDayTick(25, configured, scheduledTime, now);
}
export function resolveInterlockWake(
	configured: unknown,
	state: PaperStopRestoreState,
	alarmInfo: unknown,
	now: number,
) {
	return resolveRestoreDayWake(25, configured, state, alarmInfo, now);
}

type Id = "crossing" | "control";
type Projection = Readonly<{
	state: StopInterlockState;
	seq: number;
	exits: readonly StopInterlockExit[];
}>;
type Trace = Readonly<{
	post: number;
	begin: number;
	sync: number;
	headers: number;
	crossing: Projection;
	control: Projection;
}>;

// La date de la fixture ne dépend pas de la minute UTC d'admission du banc.
const productId = "SOL-USD",
	closeAt = STOP_RESTORE_SOL.enteredAt,
	slotAt = closeAt + 300_000;
const token = Object.freeze({ revision: 12, generation: 1 });
function level(px: number) {
	return Object.freeze([Object.freeze({ px: String(px), sz: "10", n: 1 })]);
}
export function interlockTrialEvents(id: Id) {
	const bid = id === "crossing" ? 165 : 166;
	const raw = Object.freeze({
		coin: "SOL",
		time: slotAt + 5,
		levels: Object.freeze([level(bid), level(bid + 1)]),
	});
	return Object.freeze([
		Object.freeze({
			type: "PUBLISH",
			productId,
			revision: 12,
			closeAt,
			publishedAt: slotAt - 1,
			position: STOP_RESTORE_SOL,
		}),
		Object.freeze({ type: "BEGIN", now: slotAt }),
		Object.freeze({
			type: "BOOK",
			productId,
			...token,
			slotAt,
			sentAt: slotAt + 1,
			receivedAt: slotAt + 30,
			raw,
		}),
		Object.freeze({
			type: "RESULT",
			productId,
			revision: 13,
			closeAt: slotAt,
			publishedAt: slotAt + 3000,
			position: null,
			token,
		}),
	] as const satisfies readonly StopInterlockEvent[]);
}

// Comparaison bornée par le témoin, indépendante de l'ordre des clés SQLite/JSON.
function same(actual: unknown, expected: unknown): boolean {
	if (Object.is(actual, expected)) return true;
	if (
		!actual ||
		!expected ||
		typeof actual !== "object" ||
		typeof expected !== "object" ||
		Array.isArray(actual) !== Array.isArray(expected)
	)
		return false;
	const keys = Reflect.ownKeys(expected);
	return (
		Reflect.ownKeys(actual).length === keys.length &&
		keys.every(
			(key) =>
				Object.hasOwn(actual, key) &&
				same(Reflect.get(actual, key), Reflect.get(expected, key)),
		)
	);
}
function matches(id: Id, actual: Projection) {
	const state = interlockTrialEvents(id).reduce(
		resolveStopInterlock,
		initialStopInterlock(),
	);
	if (id === "crossing")
		return (
			state.status === "closed" &&
			state.exit !== null &&
			same(actual, { state, seq: 3, exits: [state.exit] })
		);
	return (
		state.status === "flat" &&
		state.exit === null &&
		same(actual, { state, seq: 4, exits: [] })
	);
}
export function resolveInterlockTrial(trace: Trace) {
	if (!trace) return "INVALID_TRACE";
	const { post, begin, sync, headers, crossing, control } = trace;
	if (
		![post, begin, sync, headers].every(
			(t) => Number.isSafeInteger(t) && t >= 0,
		) ||
		begin < post + 250 ||
		sync < begin ||
		headers < post ||
		!matches("crossing", crossing) ||
		!matches("control", control)
	)
		return "INVALID_TRACE";
	return sync < headers ? "MATCH" : "NO_OVERLAP";
}
