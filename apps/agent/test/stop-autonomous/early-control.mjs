import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { earlySupervisor } from "./early-supervisor.mjs";

const { EarlyControl, EarlySupervisor, ControlService } = earlySupervisor(
	DurableObject,
	WorkerEntrypoint,
	Date.now,
);

export {
	ControlService,
	ControlService as default,
	EarlyControl,
	EarlySupervisor,
};
