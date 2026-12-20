import { assign, createActor, fromPromise, setup, waitFor } from "xstate";
import type {
	ContinuousBatch,
	ContinuousStages,
} from "./paper-abc-continuous.types.js";
import type { ExperimentSnapshot } from "./paper-abc-experiment.js";
import {
	type ExperimentCommand,
	type ExperimentEffects,
	type ExperimentEvent,
	type ExperimentResult,
	resolvePaperAbcExperiment,
} from "./paper-abc-experiment.resolve.js";
import { decodeExperimentMarket } from "./paper-abc-pilot.market.js";

/** One actor per local journal. Leaving fetching or applying discards late results. */
export function createPaperAbcExperiment(io: ExperimentEffects) {
	type Context = {
		result: ExperimentResult;
		previous?: ExperimentSnapshot;
		batch?: ContinuousBatch;
		stages?: ContinuousStages;
		pending?: "INIT" | "COMMIT" | "STOP" | undefined;
		stopTarget?: "failed" | "halted";
		tick?: boolean;
	};
	const clock = () => {
		try {
			return io.now();
		} catch {
			return NaN;
		}
	};
	function decide(
		c: Context,
		event: ExperimentEvent,
		extra: Parameters<typeof resolvePaperAbcExperiment>[0]["evidence"] = {},
	): Context {
		const result = resolvePaperAbcExperiment({
			control: c.result,
			manifest: io.manifest,
			now: clock(),
			event,
			evidence: {
				...(c.previous ? { snapshot: c.previous } : {}),
				...(c.batch ? { batch: c.batch } : {}),
				...(c.stages ? { stages: c.stages } : {}),
				...extra,
			},
		});
		return { ...c, result };
	}
	function unavailable(c: Context): Context {
		return {
			...c,
			result: {
				...c.result,
				state: "recovering",
				effect: "NONE",
				code: "STORAGE_UNAVAILABLE",
				nextClose: null,
			},
		};
	}
	function read(c: Context): Context {
		let s: ReturnType<ExperimentEffects["read"]>;
		try {
			s = io.read(c.pending === "COMMIT" ? c.stages : undefined);
		} catch {
			return unavailable(c);
		}
		if (s === "UNAVAILABLE") return unavailable(c);
		if (s === "EMPTY")
			return c.pending === "INIT"
				? {
						pending: undefined,
						result: {
							...c.result,
							state: "idle",
							code: "INIT_UNKNOWN",
							effect: "NONE",
							nextClose: null,
						},
					}
				: decide(c, "CONFLICT");
		if (typeof s === "string") return decide(c, s);
		if (c.pending === "INIT" && s.control.cursor !== 0)
			return decide(c, "CONFLICT");
		if (c.pending === "COMMIT") {
			const present = s.control.cursor === c.result.cursor + 1;
			if (
				!c.previous ||
				!c.stages ||
				(!present && s.control.cursor !== c.result.cursor) ||
				s.last?.fingerprint !==
					(present ? c.batch : c.previous.last)?.fingerprint ||
				!(["A", "B", "C"] as const).every(
					(a) =>
						JSON.stringify(s.books[a]) ===
						JSON.stringify(present ? c.stages![a].next : c.previous!.books[a]),
				)
			)
				return decide(c, "CONFLICT");
		}
		return decide(
			{ result: c.result, previous: s, pending: undefined },
			"RESTORED",
			{ tick: c.tick === true && !c.pending },
		);
	}
	const machine = setup({
		types: { context: {} as Context, events: {} as ExperimentCommand },
		actors: {
			collect: fromPromise<readonly unknown[], number>(
				async ({ input, signal }) => io.responses(input, signal),
			),
			stage: fromPromise<ContinuousStages, Context>(({ input }) =>
				io.stage(input.previous!, input.batch!),
			),
		},
		actions: {
			sourceUnavailable: assign(({ context }) =>
				decide(context, "SOURCE_UNAVAILABLE"),
			),
			command: assign(({ context: c, event }) => {
				if (c.pending === "STOP")
					return {
						...c,
						result: {
							...c.result,
							state: c.stopTarget ?? "halted",
							effect: "STOP" as const,
						},
					};
				let localId = null;
				if (event.type === "SIMULATE") {
					try {
						localId = io.localId();
					} catch {}
				}
				return decide(
					{ ...c, tick: event.type === "TICK" },
					event.type,
					event.type === "RESET" ? event : { localId },
				);
			}),
			check: assign(({ context: c }) => {
				let localId = null;
				try {
					localId = io.localId();
				} catch {}
				return decide(c, "CHECKED", { localId });
			}),
			initialize: assign(({ context: c }) => {
				let code: ReturnType<ExperimentEffects["initialize"]>;
				try {
					code = io.initialize(clock);
				} catch {
					code = "INIT_UNKNOWN";
				}
				return decide(
					{ ...c, pending: code === "INIT_UNKNOWN" ? "INIT" : undefined },
					code,
				);
			}),
			read: assign(({ context }) => read(context)),
			commit: assign(({ context: c }) => {
				let code: ReturnType<ExperimentEffects["commit"]>;
				try {
					code = io.commit(c.previous!, c.batch!, c.stages!, clock);
				} catch {
					code = "COMMIT_UNKNOWN";
				}
				return decide(
					{ ...c, pending: code === "COMMIT_UNKNOWN" ? "COMMIT" : undefined },
					code,
				);
			}),
			stop: assign(({ context: c }) => {
				try {
					io.stop(c.result.state === "failed" ? "failed" : "halted");
					return {
						result: {
							...c.result,
							effect: "NONE" as const,
							state:
								c.result.state === "failed"
									? ("failed" as const)
									: ("halted" as const),
							code: c.pending === "STOP" ? ("STOPPED" as const) : c.result.code,
						},
						pending: undefined,
					};
				} catch {
					return unavailable({
						...c,
						pending: "STOP",
						stopTarget: c.result.state === "failed" ? "failed" : "halted",
					});
				}
			}),
		},
	}).createMachine({
		initial: "stable",
		context: {
			result: {
				state: "idle",
				cursor: 0,
				effect: "NONE",
				code: "DISABLED",
				nextClose: null,
			},
		},
		states: {
			stable: {
				on: {
					ARM: { actions: "command", target: "route" },
					SIMULATE: { actions: "command", target: "route" },
					PREPARE: { actions: "command", target: "route" },
					TICK: { actions: "command", target: "route" },
					RECHECK: { actions: "command", target: "route" },
					RESET: { actions: "command", target: "route" },
					STOP: { actions: "command", target: "route" },
					RECOVER: { actions: "command", target: "route" },
				},
			},
			route: {
				always: [
					{
						guard: ({ context: c }) => c.result.effect === "CHECK",
						target: "checking",
					},
					{
						guard: ({ context: c }) => c.result.effect === "INIT",
						target: "initializing",
					},
					{
						guard: ({ context: c }) => c.result.effect === "READ",
						target: "recovering",
					},
					{
						guard: ({ context: c }) => c.result.effect === "FETCH",
						target: "fetching",
					},
					{
						guard: ({ context: c }) => c.result.effect === "STAGE",
						target: "applying",
					},
					{
						guard: ({ context: c }) => c.result.effect === "COMMIT",
						target: "committing",
					},
					{
						guard: ({ context: c }) => c.result.effect === "STOP",
						target: "stopping",
					},
					{ target: "stable" },
				],
			},
			checking: { entry: "check", always: "route" },
			initializing: { entry: "initialize", always: "route" },
			recovering: { entry: "read", always: "route" },
			fetching: {
				on: { STOP: { actions: "command", target: "route" } },
				invoke: {
					src: "collect",
					input: ({ context }) => context.result.cursor,
					onDone: {
						target: "route",
						actions: assign(({ context: c, event }) => {
							const batch = decodeExperimentMarket({
								cursor: c.result.cursor,
								previous: c.previous!.last,
								responses: event.output,
								now: clock(),
							});
							return typeof batch === "string"
								? decide(c, batch)
								: decide({ ...c, batch }, "BATCH_READY");
						}),
					},
					onError: { actions: "sourceUnavailable", target: "route" },
				},
				after: { 30000: { actions: "sourceUnavailable", target: "route" } },
			},
			committing: { entry: "commit", always: "route" },
			stopping: { entry: "stop", always: "stable" },
			applying: {
				on: { STOP: { actions: "command", target: "route" } },
				invoke: {
					src: "stage",
					input: ({ context }) => context,
					onDone: {
						actions: assign(({ context, event }) =>
							decide({ ...context, stages: event.output }, "ALL_STAGED"),
						),
						target: "route",
					},
					onError: {
						actions: assign(({ context }) => decide(context, "ARM_FAILED")),
						target: "route",
					},
				},
				after: {
					30000: {
						actions: assign(({ context }) => decide(context, "TIMEOUT")),
						target: "route",
					},
				},
			},
		},
	});
	const actor = createActor(machine).start();
	const snapshot = () => ({ ...actor.getSnapshot().context.result });
	const busy = () => !actor.getSnapshot().matches("stable");
	async function send(event: ExperimentCommand): Promise<ExperimentResult> {
		if (busy() && event.type !== "STOP")
			return { ...snapshot(), code: "BUSY", effect: "NONE" };
		actor.send(event);
		if (busy())
			await waitFor(actor, (s) => s.matches("stable"), { timeout: 65000 });
		return snapshot();
	}
	return { snapshot, send };
}
