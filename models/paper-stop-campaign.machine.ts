import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopCampaign,
	resolvePaperStopCampaign,
} from "./paper-stop-campaign.js";
import type {
	PaperStopCampaignEvent,
	PaperStopCampaignState,
} from "./paper-stop-campaign.types.js";

export const paperStopCampaignMachine = setup({
	types: {
		context: {} as { campaign: PaperStopCampaignState },

		events: {} as PaperStopCampaignEvent,
	},
	actions: {
		reduce: assign({
			campaign: ({ context, event }) =>
				resolvePaperStopCampaign(context.campaign, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopCampaignState["status"]) =>
			context.campaign.status === status,
	},
}).createMachine({
	id: "paperStopCampaign",
	initial: "dispatch",
	context: () => ({
		campaign: initialPaperStopCampaign(),
	}),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		waiting: {},
		pending: {},
		failed: {},
		ended: {},
		halted: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "waiting" }, target: "waiting" },
				{ guard: { type: "statusIs", params: "pending" }, target: "pending" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ target: "failed" },
			],
		},
	},
});
export function createPaperStopCampaign() {
	return createActor(paperStopCampaignMachine);
}
