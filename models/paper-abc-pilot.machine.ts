import { assign, setup } from "xstate";
import {
	type ABC_PILOT,
	initialPaperAbcPilot,
	type PilotResult,
	type PilotSignal,
	resolvePaperAbcPilot,
} from "./paper-abc-pilot.js";

type Context = { manifest: typeof ABC_PILOT | null; result: PilotResult };
// No fetch, cron, journal or private ARM actor in the offline machine. CHECKED
// is internal: a caller cannot send a verdict in place of the actual proofs.
export const paperAbcPilotMachine = setup({
	types: {
		context: {} as Context,
		input: {} as Context["manifest"],
		events: {} as PilotSignal,
	},
	actions: {
		decide: assign({
			result: ({ context, event }) =>
				resolvePaperAbcPilot({
					...event,
					event: event.type,
					manifest: context.manifest,
					previous: context.result,
				}),
		}),
		check: assign({
			result: ({ context, event }) =>
				resolvePaperAbcPilot({
					manifest: context.manifest,
					previous: context.result,
					event: "CHECKED",
					now: event.now,
					...("evidence" in event && event.evidence
						? { evidence: event.evidence }
						: {}),
				}),
		}),
	},
}).createMachine({
	id: "paperAbcPilot",
	initial: "idle",
	context: ({ input }) => ({
		manifest: structuredClone(input),
		result: initialPaperAbcPilot(),
	}),
	on: {
		PREPARE: { target: ".routing", actions: "decide" },
		RECHECK: { target: ".routing", actions: "decide" },
		ARM: { target: ".routing", actions: "decide" },
		TICK: { target: ".routing", actions: "decide" },
		STOP: { target: ".routing", actions: "decide" },
		RESET: { target: ".routing", actions: "decide" },
	},
	states: {
		idle: {},
		checking: { entry: "check", always: "routing" },
		blocked: {},
		ready: {},
		failed: {},
		halted: {},
		routing: {
			always: [
				{
					guard: ({ context }) => context.result.state === "checking",
					target: "checking",
				},
				{
					guard: ({ context }) => context.result.state === "blocked",
					target: "blocked",
				},
				{
					guard: ({ context }) => context.result.state === "ready",
					target: "ready",
				},
				{
					guard: ({ context }) => context.result.state === "failed",
					target: "failed",
				},
				{
					guard: ({ context }) => context.result.state === "halted",
					target: "halted",
				},
				{ target: "idle" },
			],
		},
	},
});
