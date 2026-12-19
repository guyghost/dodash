import { assign, createActor, fromPromise, setup, toPromise } from "xstate";
import {
	isPaperHoldoutControl,
	type PaperHoldoutScheduleEffects,
	type PaperHoldoutScheduleInput,
	type PaperHoldoutScheduleResult,
	resolvePaperHoldoutCommand,
	resolvePaperHoldoutSchedule,
} from "./paper-holdout-schedule.js";

interface ScheduleContext extends PaperHoldoutScheduleInput {
	decision:
		| ReturnType<typeof resolvePaperHoldoutCommand>
		| ReturnType<typeof resolvePaperHoldoutSchedule>
		| "SOURCE_UNAVAILABLE";
	attempted: boolean;
	now: number;
}

// Un acteur par réveil, sous le verrou de l'appelant. Seul le contrôle survit.
export function createPaperHoldoutScheduleMachine(
	effects: PaperHoldoutScheduleEffects,
) {
	const checkWindow = (input: ScheduleContext) =>
		resolvePaperHoldoutSchedule({
			...input,
			now: effects.now(),
			archive: { type: "ARCHIVE_ABSENT" },
		});
	return setup({
		types: {
			input: {} as PaperHoldoutScheduleInput,
			context: {} as ScheduleContext,
			output: {} as PaperHoldoutScheduleResult,
		},
		actors: {
			clock: fromPromise(async () => effects.now()),
			inspect: fromPromise(async () => effects.inspect()),
			capture: fromPromise(async ({ input }: { input: ScheduleContext }) => {
				const before = checkWindow(input);
				if (before !== "CAPTURE") return before;
				const outcome = await effects.capture();
				if (outcome !== "SOURCE_UNAVAILABLE") return outcome;
				const after = checkWindow(input);
				return after === "CAPTURE" ? outcome : after;
			}),
		},
		actions: {
			failed: assign({ decision: "FAILED" }),
		},
	}).createMachine({
		id: "paperHoldoutSchedule",
		initial: "routing",
		context: ({ input }) => ({
			...input,
			attempted: false,
			now: 0,
			decision: resolvePaperHoldoutCommand(input),
		}),
		states: {
			routing: {
				always: [
					{
						guard: ({ context }) => context.decision === "TICK",
						target: "checking",
					},
					{
						guard: ({ context }) => context.decision === "INSPECT",
						target: "inspecting",
					},
					{
						guard: ({ context }) => context.decision === "CAPTURE",
						target: "capturing",
					},
					{
						guard: ({ context }) => context.decision === "COMPLETE",
						target: "complete",
					},
					{
						guard: ({ context }) => context.decision === "EXPIRED",
						target: "expired",
					},
					{
						guard: ({ context }) => context.decision === "HALTED",
						target: "halted",
					},
					{
						guard: ({ context }) =>
							context.decision === "WAITING" ||
							context.decision === "SOURCE_UNAVAILABLE",
						target: "waiting",
					},
					{ target: "failed" },
				],
			},
			checking: {
				invoke: {
					src: "clock",
					onDone: {
						target: "routing",
						actions: assign(({ context, event }) => ({
							now: event.output,
							decision: resolvePaperHoldoutSchedule({
								...context,
								now: event.output,
								archive: null,
							}),
						})),
					},
					onError: "failed",
				},
			},
			inspecting: {
				invoke: {
					src: "inspect",
					onDone: {
						target: "routing",
						actions: assign(({ context, event }) => {
							const archive = event.output;
							// La relecture n'est jamais une seconde autorisation de capture.
							if (
								!archive ||
								(context.attempted && archive.type !== "ARCHIVE_VALID")
							)
								return { decision: "FAILED" as const };
							const decision = resolvePaperHoldoutSchedule({
								...context,
								now: context.now,
								archive,
							});
							return {
								decision,
								control:
									decision === "COMPLETE" && archive.type === "ARCHIVE_VALID"
										? { state: "COMPLETE" as const, sha256: archive.sha256 }
										: context.control,
							};
						}),
					},
					onError: "failed",
				},
			},
			capturing: {
				invoke: {
					src: "capture",
					input: ({ context }) => context,
					onDone: [
						{
							guard: ({ event }) =>
								event.output === "CAPTURE_WRITTEN" ||
								event.output === "CAPTURE_CONFLICT",
							target: "inspecting",
							actions: assign({ attempted: true }),
						},
						{
							guard: ({ event }) => event.output === "SOURCE_UNAVAILABLE",
							target: "waiting",
							actions: assign({ decision: "SOURCE_UNAVAILABLE" }),
						},
						{
							guard: ({ event }) => event.output === "EXPIRED",
							target: "expired",
							actions: assign({ decision: "EXPIRED" }),
						},
						{
							guard: ({ event }) => event.output === "WAITING",
							target: "waiting",
							actions: assign({ decision: "WAITING" }),
						},
						{ target: "failed" },
					],
					onError: "failed",
				},
			},
			complete: { type: "final" },
			expired: { type: "final" },
			halted: { type: "final" },
			waiting: { type: "final" },
			failed: { type: "final", entry: "failed" },
		},
		output: ({ context }) => {
			const { decision, control } = context;
			const code =
				decision === "TICK" || decision === "INSPECT" || decision === "CAPTURE"
					? "FAILED"
					: decision;
			return {
				code,
				control: {
					state: code === "SOURCE_UNAVAILABLE" ? "WAITING" : code,
					sha256: isPaperHoldoutControl(control) ? control.sha256 : null,
				},
			};
		},
	});
}

export function runPaperHoldoutSchedule(
	input: PaperHoldoutScheduleInput,
	effects: PaperHoldoutScheduleEffects,
): Promise<PaperHoldoutScheduleResult> {
	return toPromise(
		createActor(createPaperHoldoutScheduleMachine(effects), { input }).start(),
	);
}
