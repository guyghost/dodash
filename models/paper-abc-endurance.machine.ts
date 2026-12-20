import { assign, setup, transition } from "xstate";
import {
	type EnduranceEvent,
	type EnduranceEvidence,
	type EnduranceInput,
	type EnduranceManifest,
	type EnduranceResult,
	resolvePaperAbcEndurance,
} from "./paper-abc-endurance.js";

type Signal = {
	type: EnduranceEvent;
	evidence: EnduranceEvidence;
	now: number;
};
type Context = { manifest: EnduranceManifest; result: EnduranceResult };

// L'appelant exécute l'effet retourné. Aucun acteur asynchrone ni écriture entre
// la dernière vérification du budget et la transaction SQLite synchrone.
export const paperAbcEnduranceMachine = setup({
	types: {
		input: {} as EnduranceManifest,
		context: {} as Context,
		events: {} as Signal,
	},
	actions: {
		resolve: assign(({ context, event }) => ({
			result: resolvePaperAbcEndurance({
				state: context.result.state,
				manifest: context.manifest,
				event: event.type,
				evidence: event.evidence,
				now: event.now,
			}),
		})),
	},
}).createMachine({
	id: "paperAbcEndurance",
	initial: "idle",
	context: ({ input }) => ({
		manifest: input,
		result: { state: "idle", code: "IDLE", effect: "NONE" },
	}),
	on: { "*": { actions: "resolve", target: ".routing" } },
	states: {
		routing: {
			always: [
				{
					guard: ({ context }) => context.result.state === "idle",
					target: "idle",
				},
				{
					guard: ({ context }) => context.result.state === "checking",
					target: "checking",
				},
				{
					guard: ({ context }) => context.result.state === "waiting",
					target: "waiting",
				},
				{
					guard: ({ context }) => context.result.state === "recovering",
					target: "recovering",
				},
				{
					guard: ({ context }) => context.result.state === "running",
					target: "running",
				},
				{
					guard: ({ context }) => context.result.state === "comparing",
					target: "comparing",
				},
				{
					guard: ({ context }) => context.result.state === "committing",
					target: "committing",
				},
				{
					guard: ({ context }) => context.result.state === "draining",
					target: "draining",
				},
				{
					guard: ({ context }) => context.result.state === "stopped",
					target: "stopped",
				},
				{
					guard: ({ context }) => context.result.state === "completed",
					target: "completed",
				},
				{
					guard: ({ context }) => context.result.state === "halted",
					target: "halted",
				},
				{ target: "failed" },
			],
		},
		idle: {},
		checking: {},
		waiting: {},
		recovering: {},
		running: {},
		comparing: {},
		committing: {},
		draining: {},
		stopped: {},
		completed: {},
		halted: {},
		failed: {},
	},
});

/** Une transition froide, réhydratée depuis la phase durable du banc. */
export function stepPaperAbcEndurance({
	state,
	manifest,
	event,
	evidence,
	now,
}: EnduranceInput): EnduranceResult {
	const snapshot = paperAbcEnduranceMachine.resolveState({
		value: state,
		context: { manifest, result: { state, code: "IDLE", effect: "NONE" } },
	});
	const [next] = transition(paperAbcEnduranceMachine, snapshot, {
		type: event,
		evidence,
		now,
	});
	return next.context.result;
}
