import { assign, createActor, fromPromise, setup, toPromise } from "xstate";
import {
	type ContinuousBatch,
	type ContinuousEffects,
	type ContinuousResult,
	type ContinuousSnapshot,
	type ContinuousStages,
	continuousStop,
	reconcileContinuous,
	resolvePaperAbcContinuous,
	validContinuousSnapshot,
} from "./paper-abc-continuous.js";

type Wake = "TICK" | "STOP";
interface Context {
	command: Wake;
	previous?: ContinuousSnapshot;
	batch?: ContinuousBatch;
	staged?: ContinuousStages;
	result: ContinuousResult;
}
const unavailable: ContinuousResult = {
	state: "recovering",
	code: "STORAGE_UNAVAILABLE",
	nextClose: null,
	effect: "NONE",
};
const busy: ContinuousResult = { ...unavailable, code: "BUSY" };

/** Un acteur éphémère, aucune file de rattrapage. Les trois calculs sont jetables. */
export function createPaperAbcContinuousMachine(io: ContinuousEffects) {
	function decide(
		context: Context,
		event: Parameters<typeof resolvePaperAbcContinuous>[0]["event"],
	) {
		const { previous, batch, staged } = context;
		return resolvePaperAbcContinuous({
			...previous!,
			event,
			now: io.now(),
			evidence: {
				last: previous!.last,
				...(batch && { batch }),
				...(staged && { stages: staged }),
			},
		});
	}
	return setup({
		types: {
			context: {} as Context,
			input: {} as Wake,
			output: {} as ContinuousResult,
		},
		actors: {
			read: fromPromise(
				async ({ input }: { input: Context }): Promise<Partial<Context>> => {
					const snap = io.read(input.staged);
					if (snap === "BUSY") return { result: busy };
					if (snap === "CONFLICT" || !validContinuousSnapshot(snap))
						return { result: continuousStop("CONFLICT") };
					if (input.staged)
						return {
							result: reconcileContinuous(
								input.previous!,
								snap,
								input.batch!,
								input.staged,
								io.now(),
							),
						};
					return {
						previous: snap,
						result: resolvePaperAbcContinuous({
							...snap,
							now: io.now(),
							event: input.command,
						}),
					};
				},
			),
			fetch: fromPromise<ContinuousBatch | "SOURCE_UNAVAILABLE", Context>(
				async ({ input, signal }) => {
					const previous = structuredClone(input.previous!);
					if (decide(input, "TICK").effect !== "FETCH")
						return "SOURCE_UNAVAILABLE";
					return io.fetch(input.result.nextClose!, previous, signal);
				},
			),
			stage: fromPromise(
				async ({ input }: { input: Context }): Promise<ContinuousStages> => {
					const previous = input.previous!;
					const batch = input.batch!;
					const shared = await io.indicators?.(
						structuredClone(batch),
						structuredClone(previous),
					);
					const [A, B, C] = await Promise.all(
						(["A", "B", "C"] as const).map((arm) =>
							io.stage(
								arm,
								structuredClone(previous.books[arm]),
								structuredClone(batch),
								structuredClone(shared),
								previous.control.cursor,
							),
						),
					);
					return { A: A!, B: B!, C: C! };
				},
			),
			commit: fromPromise(async ({ input }: { input: Context }) => {
				// Dernière garde temporelle dans le même tour que la transaction synchrone.
				const result = decide(input, "ALL_STAGED");
				if (result.effect !== "COMMIT") return result;
				let code: ReturnType<ContinuousEffects["commit"]>;
				try {
					code = io.commit(input.previous!, input.batch!, input.staged!);
				} catch {
					code = "COMMIT_UNKNOWN";
				}
				return decide(input, code);
			}),
			stop: fromPromise(async ({ input }: { input: Context }) =>
				io.stop(
					input.result.state === "failed" ? "failed" : "halted",
					input.result.code,
				),
			),
		},
		actions: {
			unavailable: assign({ result: unavailable }),
			sourceUnavailable: assign(({ context }) => ({
				result: decide(context, "SOURCE_UNAVAILABLE"),
			})),
		},
	}).createMachine({
		id: "paperAbcContinuous",
		initial: "recovering",
		context: ({ input }) => ({ command: input, result: unavailable }),
		states: {
			recovering: {
				invoke: {
					src: "read",
					input: ({ context }) => context,
					onDone: {
						actions: assign(({ event }) => event.output),
						target: "routing",
					},
					onError: { actions: "unavailable", target: "done" },
				},
			},
			routing: {
				always: [
					{
						guard: ({ context }) => context.result.effect === "FETCH",
						target: "fetching",
					},
					{
						guard: ({ context }) => context.result.effect === "STAGE",
						target: "applying",
					},
					{
						guard: ({ context }) => context.result.effect === "COMMIT",
						target: "committing",
					},
					{
						guard: ({ context }) => context.result.effect === "READ",
						target: "recovering",
					},
					{
						guard: ({ context }) => context.result.effect === "STOP",
						target: "stopping",
					},
					{ target: "done" },
				],
			},
			fetching: {
				invoke: {
					src: "fetch",
					input: ({ context }) => context,
					onDone: {
						target: "routing",
						actions: assign(({ context, event }) => {
							const batch = event.output;
							return batch === "SOURCE_UNAVAILABLE"
								? { result: decide(context, batch) }
								: {
										batch,
										result: decide({ ...context, batch }, "BATCH_READY"),
									};
						}),
					},
					onError: { target: "routing", actions: "sourceUnavailable" },
				},
				after: { 30000: { target: "routing", actions: "sourceUnavailable" } },
			},
			applying: {
				invoke: {
					src: "stage",
					input: ({ context }) => context,
					onDone: {
						target: "routing",
						actions: assign(({ context, event }) => ({
							staged: event.output,
							result: decide(
								{ ...context, staged: event.output },
								"ALL_STAGED",
							),
						})),
					},
					onError: {
						target: "routing",
						actions: assign(({ context }) => ({
							result: decide(context, "ARM_FAILED"),
						})),
					},
				},
				after: {
					30000: {
						target: "routing",
						actions: assign(({ context }) => ({
							result: decide(context, "TIMEOUT"),
						})),
					},
				},
			},
			committing: {
				invoke: {
					src: "commit",
					input: ({ context }) => context,
					onDone: {
						target: "routing",
						actions: assign(({ event }) => ({ result: event.output })),
					},
					onError: { target: "recovering" },
				},
			},
			stopping: {
				invoke: {
					src: "stop",
					input: ({ context }) => context,
					onDone: "done",
					onError: { actions: "unavailable", target: "done" },
				},
			},
			done: { type: "final" },
		},
		output: ({ context }) => context.result,
	});
}

const running = new WeakSet<ContinuousEffects>();
export async function runPaperAbcContinuousWake(
	io: ContinuousEffects,
	event: Wake = "TICK",
): Promise<ContinuousResult> {
	if (running.has(io) && event === "TICK") return busy;
	if (event === "TICK") running.add(io);
	try {
		return await toPromise(
			createActor(createPaperAbcContinuousMachine(io), {
				input: event,
			}).start(),
		);
	} finally {
		if (event === "TICK") running.delete(io);
	}
}
