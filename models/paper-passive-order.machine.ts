import { assign, setup } from "xstate";
import {
	type PassiveObservation,
	type PassiveOrder,
	type PassiveResolution,
	resolvePassiveOrder,
	validatePassiveOrder,
} from "./paper-passive-order.js";

interface PassiveOrderContext {
	readonly order: PassiveOrder;
	readonly resolution: PassiveResolution | null;
}

type PassiveOrderEvent =
	| {
			readonly type: "CANDLE_OBSERVED";
			readonly observedAt: number;
			readonly observation: PassiveObservation;
	  }
	| {
			readonly type: "FILL_CONFIRMED";
			readonly fill: {
				readonly clientOrderId: string;
				readonly price: number;
				readonly quantity: number;
				readonly executedAt: number;
			};
	  }
	| { readonly type: "FILL_REJECTED" };

export const paperPassiveOrderMachine = setup({
	types: {
		input: {} as PassiveOrder,
		context: {} as PassiveOrderContext,
		events: {} as PassiveOrderEvent,
	},
}).createMachine({
	id: "paperPassiveOrder",
	context: ({ input }) => {
		const order = Object.freeze({
			...input,
			priorStop:
				input.priorStop === null ? null : Object.freeze({ ...input.priorStop }),
		});
		return { order, resolution: validatePassiveOrder(order) };
	},
	initial: "pending",
	states: {
		pending: {
			on: {
				CANDLE_OBSERVED: {
					actions: assign({
						resolution: ({ context, event }) =>
							Object.freeze(
								resolvePassiveOrder(
									context.order,
									event.observation,
									event.observedAt,
								),
							),
					}),
				},
			},
			always: [
				{
					guard: ({ context }) => context.resolution?.kind === "FAIL",
					target: "failed",
				},
				{
					guard: ({ context }) => context.resolution?.kind === "CANCEL",
					target: "cancelled",
				},
				{
					guard: ({ context }) => context.resolution?.kind === "EXPIRE",
					target: "expired",
				},
				{
					guard: ({ context }) => context.resolution?.kind === "FILL",
					target: "settling",
				},
			],
		},
		settling: {
			on: {
				FILL_CONFIRMED: [
					{
						guard: ({ context: { order, resolution }, event: { fill } }) =>
							resolution?.kind === "FILL" &&
							fill?.clientOrderId === order.clientOrderId &&
							fill.price === resolution.price &&
							fill.quantity === order.quantity &&
							fill.executedAt === resolution.effectiveAt,
						target: "filled",
					},
					{
						target: "failed",
						actions: assign({
							resolution: { kind: "FAIL", reason: "INVALID_FILL_PROOF" },
						}),
					},
				],
				FILL_REJECTED: {
					target: "failed",
					actions: assign({
						resolution: { kind: "FAIL", reason: "BROKER_REJECTED" },
					}),
				},
			},
		},
		filled: { type: "final" },
		cancelled: { type: "final" },
		expired: { type: "final" },
		failed: { type: "final" },
	},
});
