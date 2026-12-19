import { assign, setup } from "xstate";
import {
	advancePaperAbcMonitor,
	canSimulate,
	initialPaperAbcMonitor,
	type PaperAbcMonitorContext,
	type PaperAbcMonitorEvent,
} from "./paper-abc-monitor.js";

/** Un scénario par page : aucune horloge autonome, aucun envoi au moteur. */
export const paperAbcMonitorMachine = setup({
	types: {
		context: {} as PaperAbcMonitorContext,
		events: {} as PaperAbcMonitorEvent,
	},
	guards: {
		allowed: ({ context, event }) => canSimulate(context, event.type),
	},
	actions: {
		observe: assign(({ context, event }) =>
			advancePaperAbcMonitor(context, event),
		),
	},
}).createMachine({
	id: "paperAbcMonitor",
	context: () => initialPaperAbcMonitor(),
	initial: "idle",
	on: { "*": { guard: "allowed", actions: "observe", target: ".checking" } },
	states: {
		idle: { always: "checking" },
		checking: {
			always: [
				{
					guard: ({ context }) => context.status === "healthy",
					target: "healthy",
				},
				{
					guard: ({ context }) => context.status === "waiting",
					target: "waiting",
				},
				{
					guard: ({ context }) => context.status === "warning",
					target: "warning",
				},
				{
					guard: ({ context }) => context.status === "critical",
					target: "critical",
				},
				{
					guard: ({ context }) => context.status === "halted",
					target: "halted",
				},
				{ guard: ({ context }) => context.status === "ended", target: "ended" },
				{ target: "failed" },
			],
		},
		healthy: {},
		waiting: {},
		warning: {},
		critical: {},
		halted: {},
		failed: {},
		ended: {},
	},
});
