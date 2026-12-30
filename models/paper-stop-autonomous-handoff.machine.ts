import { assign, createActor, setup } from "xstate";
import {
	initialEarlyHandoff,
	resolveEarlyHandoff,
} from "./paper-stop-autonomous-handoff.js";
import type {
	EarlyHandoffEvent,
	EarlyHandoffState,
} from "./paper-stop-autonomous-handoff.types.js";

function machine() {
	return setup({
		types: {
			context: {} as { control: EarlyHandoffState },
			events: {} as EarlyHandoffEvent,
		},
		actions: {
			reduce: assign({
				control: ({ context, event }) =>
					resolveEarlyHandoff(context.control, event),
			}),
		},
		guards: {
			phaseIs: ({ context }, phase: EarlyHandoffState["phase"]) =>
				context.control.phase === phase,
		},
	}).createMachine({
		id: "earlyHandoff",
		initial: "idle",
		context: () => ({ control: initialEarlyHandoff() }),
		on: { "*": { actions: "reduce", target: ".dispatch" } },
		states: {
			idle: {},
			audited: {},
			collecting: {},
			assembled: {},
			checking: {},
			complete: {},
			halted: {},
			failed: {},
			dispatch: {
				always: [
					{ guard: { type: "phaseIs", params: "idle" }, target: "idle" },
					{ guard: { type: "phaseIs", params: "audited" }, target: "audited" },
					{
						guard: { type: "phaseIs", params: "collecting" },
						target: "collecting",
					},
					{
						guard: { type: "phaseIs", params: "assembled" },
						target: "assembled",
					},
					{
						guard: { type: "phaseIs", params: "checking" },
						target: "checking",
					},
					{
						guard: { type: "phaseIs", params: "complete" },
						target: "complete",
					},
					{ guard: { type: "phaseIs", params: "halted" }, target: "halted" },
					{ target: "failed" },
				],
			},
		},
	});
}
// Do not retain this offline actor in bundles that only import other models.
export const earlyHandoffMachine = /* @__PURE__ */ machine();
export function createEarlyHandoffActor() {
	return createActor(earlyHandoffMachine);
}
