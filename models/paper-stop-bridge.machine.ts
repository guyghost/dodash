import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopBridge,
	type PaperStopBridgeEvent,
	type PaperStopBridgeState,
	resolvePaperStopBridge,
} from "./paper-stop-bridge.js";

/** A passive actor consumes publications; it never invokes the economic engine. */
export const paperStopBridgeMachine = setup({
	types: {
		context: {} as { bridge: PaperStopBridgeState },
		input: {} as { productId: string },
		events: {} as PaperStopBridgeEvent,
	},
	actions: {
		reduce: assign({
			bridge: ({ context, event }) =>
				resolvePaperStopBridge(context.bridge, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopBridgeState["status"]) =>
			context.bridge.status === status,
	},
}).createMachine({
	id: "paperStopBridge",
	initial: "dispatch",
	context: ({ input }) => ({ bridge: initialPaperStopBridge(input.productId) }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		flat: {},
		open: {},
		failed: {},
		halted: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "flat" }, target: "flat" },
				{ guard: { type: "statusIs", params: "open" }, target: "open" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createPaperStopBridge(productId: string) {
	return createActor(paperStopBridgeMachine, { input: { productId } });
}
