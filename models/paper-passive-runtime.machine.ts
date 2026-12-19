import { assign, setup } from "xstate";
import { resolvePassiveOrder } from "./paper-passive-order.js";
import {
	resolvePassiveAdmission,
	verifyPassiveSettlement,
} from "./paper-passive-runtime.js";
import type {
	PassiveAdmissionInput,
	PassiveRuntimeContext,
	PassiveRuntimeEvent,
} from "./paper-passive-runtime.types.js";

const confirm = [
	{ guard: "validProof", target: "filled" },
	{ target: "failed", actions: "invalidProof" },
] as const;
const recovery = {
	RECOVERY_CONFIRMED: { actions: "recover" },
	RESET: { guard: "recovered", target: "reconciled" },
} as const;
export const paperPassiveRuntimeMachine = setup({
	types: {
		context: {} as PassiveRuntimeContext,
		input: {} as PassiveAdmissionInput,
		events: {} as PassiveRuntimeEvent,
	},
	guards: {
		invalid: ({ context }) => !resolvePassiveAdmission(context.admission).ok,
		canControl: ({ event }) => "canControl" in event && event.canControl,
		recovered: ({ context }) => context.recovered,
		validProof: ({ context, event }) =>
			event.type === "FILL_CONFIRMED" &&
			context.resolution?.kind === "FILL" &&
			verifyPassiveSettlement({
				admission: context.admission,
				proof: event.proof,
				expectedPortfolio: event.expectedPortfolio,
			}).ok,
	},
	actions: {
		observe: assign(({ context, event }) =>
			event.type === "CANDLE_OBSERVED"
				? {
						resolution: resolvePassiveOrder(
							context.admission.order,
							event.observation,
							event.observedAt,
						),
					}
				: {},
		),
		cancel: assign(({ event }) =>
			event.type === "STOP_REQUESTED" ||
			event.type === "KILL_SWITCH_ENGAGED" ||
			event.type === "PERMISSION_REVOKED"
				? { control: event.type }
				: {},
		),
		recover: assign({ recovered: true }),
		invalidProof: assign({
			resolution: { kind: "FAIL", reason: "INVALID_FILL_PROOF" },
		}),
	},
}).createMachine({
	id: "paperPassiveRuntime",
	initial: "pending",
	context: ({ input }) => ({
		admission: structuredClone(input),
		resolution: null,
		control: null,
		recovered: false,
	}),
	states: {
		pending: {
			always: [
				{ guard: "invalid", target: "failed" },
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
			on: {
				CANDLE_OBSERVED: { actions: "observe" },
				STOP_REQUESTED: {
					guard: "canControl",
					target: "cancelled",
					actions: "cancel",
				},
				KILL_SWITCH_ENGAGED: {
					guard: "canControl",
					target: "cancelled",
					actions: "cancel",
				},
				PERMISSION_REVOKED: { target: "cancelled", actions: "cancel" },
			},
		},
		settling: {
			on: {
				FILL_CONFIRMED: confirm,
				FILL_REJECTED: "failed",
				RESTORED: "reconciling",
				OUTCOME_UNKNOWN: "reconciling",
			},
		},
		reconciling: {
			on: {
				FILL_CONFIRMED: confirm,
				PENDING_CONFIRMED: "settling",
				RECONCILIATION_FAILED: "failed",
			},
		},
		failed: { on: recovery },
		halted: { on: recovery },
		reconciled: { type: "final" },
		filled: { type: "final" },
		cancelled: { type: "final" },
		expired: { type: "final" },
	},
});
