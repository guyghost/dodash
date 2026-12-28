import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { earlyDispatch } from "./early-dispatch.mjs";

const { AutonomousOwner, EarlyService } = earlyDispatch(
	DurableObject,
	WorkerEntrypoint,
	Date.now,
);

export { AutonomousOwner, EarlyService };
export default { fetch: () => new Response(null, { status: 403 }) };
