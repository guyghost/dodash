// Local-only. Replace the clock, not the fetch, RPC, SQLite or cancellation.
// Miniflare intercepts every outbound request at the runtime boundary.
import { DurableObject } from "cloudflare:workers";
import { sharedProbeWorker } from "./shared-worker.mjs";

const at = Date.UTC(2026, 11, 29, 1, 10);
const scheduledTime = at - 60000 + 49000;
let now = scheduledTime + 1255;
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
		now = scheduledTime + 1255;
		const code = await worker.scheduled(
			{ scheduledTime, cron: "9 1 29 12 *", noRetry() {} },
			env,
		);
		return Response.json({ code });
	},
};
