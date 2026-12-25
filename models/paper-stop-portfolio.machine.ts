import { assign, createActor, setup } from "xstate";
import {
	initialStopPortfolio,
	resolveStopPortfolio,
} from "./paper-stop-portfolio.js";
import type {
	StopPortfolioEvent,
	StopPortfolioState,
} from "./paper-stop-portfolio.types.js";
export const paperStopPortfolioMachine = setup({
	types: {
		context: {} as { control: StopPortfolioState },
		events: {} as StopPortfolioEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopPortfolio(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopPortfolioState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopPortfolio",
	initial: "idle",
	context: () => ({ control: initialStopPortfolio() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		watching: {},
		computing: {},
		accepted: {},
		reconcileRequired: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "watching" }, target: "watching" },
				{
					guard: { type: "statusIs", params: "computing" },
					target: "computing",
				},
				{ guard: { type: "statusIs", params: "accepted" }, target: "accepted" },
				{
					guard: { type: "statusIs", params: "reconcileRequired" },
					target: "reconcileRequired",
				},
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createStopPortfolioActor() {
	return createActor(paperStopPortfolioMachine);
}
