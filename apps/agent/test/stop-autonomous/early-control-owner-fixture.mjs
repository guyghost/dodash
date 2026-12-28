import { WorkerEntrypoint } from "cloudflare:workers";

const ids = new Set();
let launches = 0,
	stops = 0;
const confirmed = (status) => ({ status, confirmed: true });
export class EarlyService extends WorkerEntrypoint {
	qualify() {
		launches++;
		return confirmed("RUNNING");
	}
	observe() {
		if (stops)
			return confirmed(this.env.MODE === "UNCLOSED" ? "FAILED" : "STOPPED");
		if (this.env.MODE === "UNCONFIRMED")
			return { status: "RUNNING", confirmed: false };
		return confirmed(ids.size >= this.env.COUNT ? "STOP_READY" : "RUNNING");
	}
	async pulse({ id, at }) {
		if (ids.has(id)) throw Error("REPLAY");
		ids.add(id);
		switch (this.env.MODE) {
			case "MISMATCH":
				return { id: "stale", ackAt: at };
			case "PAST":
				return { id, ackAt: at - 1 };
			case "FUTURE":
				return { id, ackAt: at + 1 };
			case "TIMEOUT":
				await new Promise((r) => setTimeout(r, 2200));
				break;
			case "BUSY":
				if (ids.size === 2) await new Promise((r) => setTimeout(r, 1200));
				break;
		}
		return { id, ackAt: at };
	}
	async stop() {
		stops++;
		if (this.env.MODE === "SLOW_STOP")
			await new Promise((resolve) => setTimeout(resolve, 750));
		return confirmed(this.env.MODE === "STOP_LOST" ? "FAILED" : "STOPPED");
	}
	stats() {
		return { launches, pulses: ids.size, stops };
	}
}
