import { assign, createActor, fromPromise, setup, waitFor } from "xstate";
import {
	type ActivationCommand,
	type ActivationEffects,
	type ActivationEvent,
	type ActivationSnapshot,
	type ActivationTick,
	initialPaperAbcActivation,
	resolvePaperAbcActivation,
} from "./paper-abc-activation.js";
import type { ActivationSeal } from "./paper-abc-activation.proofs.js";

// No event can supply the proof reader, a CHECKED result or a target address.
export function createPaperAbcActivation(
	io: ActivationEffects,
	restore?: ActivationSeal,
) {
	function clock() {
		try {
			return io.now();
		} catch {
			return NaN;
		}
	}
	const step = (previous: ActivationSnapshot, event: ActivationEvent) =>
		resolvePaperAbcActivation({ previous, event, now: clock() });
	const machine = setup({
		types: {
			context: {} as ActivationSnapshot,
			events: {} as ActivationCommand,
		},
		actors: {
			tick: fromPromise<ActivationTick, ActivationSeal>(({ input }) =>
				io.tick({ ...input }),
			),
		},
		actions: {
			decide: assign(({ context, event }) => step(context, event)),
			read: assign(({ context }) => {
				let dossier: ReturnType<ActivationEffects["read"]> | null;
				try {
					dossier = io.read();
				} catch {
					dossier = null;
				}
				return step(context, { type: "CHECKED", dossier });
			}),
			initialize: assign(({ context }) => {
				let result: ReturnType<ActivationEffects["initialize"]>;
				try {
					result = io.initialize(
						{ ...context.seal! },
						() => io.read(),
						() => {
							const t = clock();
							return t < context.now ? NaN : t;
						},
					);
				} catch {
					result = "INIT_UNKNOWN";
				}
				return step(context, { type: "INITIALIZED", result });
			}),
			recover: assign(({ context }) => {
				let result: ReturnType<ActivationEffects["readControl"]>;
				try {
					result = io.readControl({ ...context.seal! });
				} catch {
					result = "UNAVAILABLE";
				}
				return step(context, { type: "CONTROL", result });
			}),
			stop: assign(({ context }) => {
				let durable = false;
				try {
					io.stop();
					durable = true;
				} catch {
					/* No reset until a durable STOP succeeds. */
				}
				return step(context, { type: "STOP_RESULT", durable });
			}),
		},
	}).createMachine({
		id: "localPaperAbcActivation",
		initial: "stable",
		context: () => initialPaperAbcActivation(restore),
		on: { STOP: { actions: "decide", target: ".routing" } },
		states: {
			stable: {
				on: {
					PREPARE: { actions: "decide", target: "routing" },
					RECHECK: { actions: "decide", target: "routing" },
					ARM: { actions: "decide", target: "routing" },
					RECOVER: { actions: "decide", target: "routing" },
					RESET: { actions: "decide", target: "routing" },
					TICK: { actions: "decide", target: "routing" },
				},
			},
			routing: {
				always: [
					{
						guard: ({ context }) => context.effect === "READ_PROOFS",
						target: "reading",
					},
					{
						guard: ({ context }) => context.effect === "INIT_ONCE",
						target: "initializing",
					},
					{
						guard: ({ context }) => context.effect === "READ_CONTROL",
						target: "recovering",
					},
					{
						guard: ({ context }) => context.effect === "PERSIST_STOP",
						target: "stopping",
					},
					{
						guard: ({ context }) => context.effect === "RUN_TICK",
						target: "ticking",
					},
					{ target: "stable" },
				],
			},
			reading: { entry: "read", always: "routing" },
			initializing: { entry: "initialize", always: "routing" },
			recovering: { entry: "recover", always: "routing" },
			stopping: { entry: "stop", always: "routing" },
			ticking: {
				invoke: {
					src: "tick",
					input: ({ context }) => context.seal!,
					onDone: {
						actions: assign(({ context, event }) =>
							step(context, { type: "TICK_RESULT", result: event.output }),
						),
						target: "stable",
					},
					onError: {
						actions: assign(({ context }) =>
							step(context, {
								type: "TICK_RESULT",
								result: { code: "STORAGE_UNAVAILABLE", ended: false },
							}),
						),
						target: "stable",
					},
				},
			},
		},
	});
	const actor = createActor(machine).start();
	const snapshot = () => structuredClone(actor.getSnapshot().context);
	async function send(event: ActivationCommand): Promise<ActivationSnapshot> {
		if (actor.getSnapshot().matches("ticking") && event.type !== "STOP")
			return { ...snapshot(), effect: "NONE", code: "BUSY" };
		actor.send(event);
		if (actor.getSnapshot().matches("ticking"))
			await waitFor(actor, (s) => s.matches("stable"));
		return snapshot();
	}
	return { send, snapshot };
}
