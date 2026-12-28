import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { earlyOwner } from "./early-worker.mjs";

const { AutonomousOwner, EarlyService } = earlyOwner(
	DurableObject,
	WorkerEntrypoint,
	Date.now,
);

export { AutonomousOwner, EarlyService };
export default { fetch: () => new Response(null, { status: 403 }) };
