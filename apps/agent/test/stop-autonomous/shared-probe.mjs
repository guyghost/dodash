import { DurableObject } from "cloudflare:workers";
import { sharedProbeWorker } from "./shared-worker.mjs";

// Only this temporary build connects the anonymous reader to the public network.
const { AutonomousOwner, worker } = sharedProbeWorker(DurableObject, {
	now: Date.now,
	wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	request: (url, init) => fetch(url, init),
});

export { AutonomousOwner, worker as default };
