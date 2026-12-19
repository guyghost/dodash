import { assign, setup } from "xstate";
import {
	paperAbcOpen,
	paperAbcReconciled,
	paperAbcStart,
	resolvePaperAbcBatch,
} from "./paper-abc-parallel.js";
import type {
	PaperAbcBatch,
	PaperAbcContext,
	PaperAbcEvent,
	PaperAbcSnapshot,
} from "./paper-abc-parallel.types.js";

function initial(): PaperAbcContext {
	return {
		cursor: null,
		batch: null,
		stopRequested: false,
		endRequested: false,
	};
}
function immutableView(snapshot: PaperAbcSnapshot) {
	const view = structuredClone(snapshot);
	for (const candle of view.candles) Object.freeze(candle);
	Object.freeze(view.candles);
	return Object.freeze(view);
}
function receive(context: PaperAbcContext, event: PaperAbcEvent) {
	if (!context.cursor || event.type !== "BATCH_RECEIVED") return null;
	return resolvePaperAbcBatch(paperAbcOpen(context.cursor, event.snapshot))
		.type;
}
function staged(batch: PaperAbcBatch | null, event: PaperAbcEvent) {
	if (!batch || event.type !== "ARM_STAGED") return null;
	return { ...batch, receipts: [...batch.receipts, event.receipt] };
}
const stop = { target: "halted" };
const fail = { target: "failed" };
const pending = {
	STOP: { actions: "requestStop" },
	WINDOW_ENDED: { actions: "requestEnd" },
} as const;

/** The shell dispatches the frozen view in applying, and persists only in committing. */
export const paperAbcParallelMachine = setup({
	types: { context: {} as PaperAbcContext, events: {} as PaperAbcEvent },
	guards: {
		checked: ({ event }) =>
			event.type === "PREFLIGHT_OK" &&
			!!paperAbcStart(event.preflight, event.cursor),
		applicable: ({ context, event }) => receive(context, event) === "APPLY",
		ignore: ({ context, event }) => {
			const result = receive(context, event);
			return result === "WAIT" || result === "DUPLICATE";
		},
		sameBatch: ({ context, event }) =>
			event.type === "BATCH_RECEIVED" &&
			receive(context, event) === "APPLY" &&
			event.snapshot.fingerprint === context.batch?.snapshot.fingerprint,
		coherent: ({ context, event }) => {
			const batch = staged(context.batch, event);
			if (!batch) return false;
			const result = resolvePaperAbcBatch(batch);
			return result.type === "WAIT" || result.type === "COMMIT";
		},
		ready: ({ context }) =>
			!!context.batch && resolvePaperAbcBatch(context.batch).type === "COMMIT",
		reconciled: ({ context, event }) =>
			!!context.batch &&
			event.type === "RECOVER" &&
			paperAbcReconciled(context.batch, event.proof, event.cursor),
		stopping: ({ context }) => context.stopRequested,
		ending: ({ context }) => context.endRequested,
	},
	actions: {
		initialize: assign(({ event }) =>
			event.type === "PREFLIGHT_OK"
				? {
						cursor: structuredClone(
							paperAbcStart(event.preflight, event.cursor),
						),
					}
				: {},
		),
		open: assign(({ context, event }) =>
			context.cursor && event.type === "BATCH_RECEIVED"
				? { batch: paperAbcOpen(context.cursor, immutableView(event.snapshot)) }
				: {},
		),
		stage: assign(({ context, event }) => ({
			batch: staged(context.batch, structuredClone(event)),
		})),
		advance: assign(({ context }) => {
			const result = context.batch && resolvePaperAbcBatch(context.batch);
			return result?.type === "COMMIT"
				? { cursor: result.cursor, batch: null }
				: {};
		}),
		recover: assign(({ event }) =>
			event.type === "RECOVER"
				? { cursor: structuredClone(event.cursor), batch: null }
				: {},
		),
		discard: assign({ batch: null }),
		requestStop: assign({ stopRequested: true }),
		requestEnd: assign({ endRequested: true }),
		reset: assign(initial),
	},
}).createMachine({
	id: "paperAbcParallel",
	initial: "idle",
	context: initial,
	states: {
		idle: { on: { BEGIN_LOCAL_SIMULATION: "checking" } },
		checking: {
			on: {
				PREFLIGHT_OK: [
					{ guard: "checked", actions: "initialize", target: "waiting" },
					fail,
				],
				PREFLIGHT_FAILED: fail,
				STOP: stop,
			},
		},
		waiting: {
			on: {
				BATCH_RECEIVED: [
					{ guard: "ignore" },
					{ guard: "applicable", actions: "open", target: "applying" },
					stop,
				],
				STOP: stop,
				WINDOW_ENDED: "ended",
			},
		},
		applying: {
			on: {
				BATCH_RECEIVED: [{ guard: "sameBatch" }, { guard: "ignore" }, stop],
				ARM_STAGED: [{ guard: "coherent", actions: "stage" }, stop],
				BATCH_READY: { guard: "ready", target: "committing" },
				ARM_FAILED: fail,
				BATCH_TIMEOUT: fail,
				STOP: stop,
				WINDOW_ENDED: { actions: "requestEnd" },
			},
		},
		committing: {
			on: {
				...pending,
				COMMIT_OK: { target: "settled", actions: "advance" },
				COMMIT_UNKNOWN: "recovering",
			},
		},
		recovering: {
			on: {
				...pending,
				RECOVER: [
					{ guard: "reconciled", actions: "recover", target: "settled" },
					stop,
				],
			},
		},
		settled: {
			always: [
				{ guard: "stopping", target: "halted" },
				{ guard: "ending", target: "ended" },
				{ target: "waiting" },
			],
		},
		failed: {
			entry: "discard",
			on: { RESET: { actions: "reset", target: "idle" } },
		},
		halted: {
			entry: "discard",
			on: { RESET: { actions: "reset", target: "idle" } },
		},
		ended: { type: "final" },
	},
});
