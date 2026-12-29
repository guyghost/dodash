import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { earlyControl } from "./early-control-worker.mjs";
import { x64Refusal } from "./x64-witness.mjs";

const { EarlyControl, ControlService } = earlyControl(
	DurableObject,
	WorkerEntrypoint,
	Date.now,
	undefined,
	x64Refusal,
);

export { ControlService, ControlService as default, EarlyControl };
