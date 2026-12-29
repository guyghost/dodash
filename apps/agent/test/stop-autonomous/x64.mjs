// V6-CF: never export the dual-purpose dispatcher in this namespace.
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { earlyContainer } from "./early-container.mjs";
import { createQualificationOwner } from "./early-worker.mjs";
import { x64Refusal, x64Witness } from "./x64-witness.mjs";

const { AutonomousOwner, EarlyService } = createQualificationOwner(
	"P2.1z10g-x64-qualification",
	DurableObject,
	WorkerEntrypoint,
	Date.now,
	(ctx, _env, beforeCall) => ({
		storage: ctx.storage,
		refuse: x64Refusal(),
		box: earlyContainer(x64Witness(ctx.container), beforeCall),
	}),
);

export { AutonomousOwner, EarlyService };
export default { fetch: () => new Response(null, { status: 403 }) };
