import { DurableObject } from "cloudflare:workers";

// Keep the namespace and SQLite history, without any RPC, alarm or boot path.
export class AutonomousOwner extends DurableObject {}
export default { fetch: () => new Response(null, { status: 403 }) };
