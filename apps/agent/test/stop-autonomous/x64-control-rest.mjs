import { DurableObject } from "cloudflare:workers";

// Keep the namespace and its evidence. No forwarding, alarm or Cron handler.
export class EarlyControl extends DurableObject {
	fetch() {
		return new Response(null, { status: 403 });
	}
}
export default { fetch: () => new Response(null, { status: 403 }) };
