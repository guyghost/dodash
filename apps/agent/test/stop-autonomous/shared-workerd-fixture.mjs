// Local-only. Replace the clock, not the fetch, RPC, SQLite or cancellation.
// Miniflare intercepts every outbound request at the runtime boundary.
import { DurableObject } from "cloudflare:workers";
import { sharedProbeWorker } from "./shared-worker.mjs";

const at = Date.UTC(2026, 11, 29, 1, 10);
let now = at + 38000;
const { AutonomousOwner, worker } = sharedProbeWorker(DurableObject, {
	now: () => now,
	wait: async (ms) => {
		now += ms;
	},
	request: (url, init) => fetch(url, init),
});

export { AutonomousOwner };
export default {
	async fetch(_req, env) {
		now = at + 38000;
		const code = await worker.scheduled(
			{ scheduledTime: now, cron: "10 1 29 12 *", noRetry() {} },
			env,
		);
		return Response.json({ code });
	},
};
