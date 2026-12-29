import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { createQualificationControl } from "./early-control-worker.mjs";
import { x64Refusal } from "./x64-witness.mjs";

const { EarlyControl, ControlService } = createQualificationControl(
	"P2.1z10d-x64-control",
	DurableObject,
	WorkerEntrypoint,
	Date.now,
	undefined,
	x64Refusal,
);

export { ControlService, ControlService as default, EarlyControl };
