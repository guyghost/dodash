import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { earlyControl } from "./early-control-worker.mjs";

const { EarlyControl, ControlService } = earlyControl(
	DurableObject,
	WorkerEntrypoint,
	Date.now,
);

export { ControlService, ControlService as default, EarlyControl };
