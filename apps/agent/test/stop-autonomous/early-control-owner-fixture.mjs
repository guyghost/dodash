import { WorkerEntrypoint } from "cloudflare:workers";

const ids = new Set();
const uuid =
	/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
let pending = null,
	confirms = 0;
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
		if (pending) throw Error("PENDING");
		return confirmed(confirms >= this.env.COUNT ? "STOP_READY" : "RUNNING");
	}
	async pulse(message) {
		const { type, id, nonce } = message;
		if (stops || typeof id !== "string" || !uuid.test(id))
			throw Error("INVALID");
		const mode = this.env.MODE;
		if (type === "PREPARE") {
			if (pending || ids.has(id) || Object.keys(message).length !== 2)
				throw Error("INVALID");
			ids.add(id);
			const challenge = { type: "CHALLENGE", id, nonce: crypto.randomUUID() };
			pending = challenge;
			if (mode === "BUSY_PREPARE" && ids.size === 2)
				await new Promise((r) => setTimeout(r, 1200));
			if (mode === "OLD") return { id, ackAt: 0 };
			if (mode === "CHALLENGE_ID")
				return { ...challenge, id: crypto.randomUUID() };
			return challenge;
		}
		if (
			type !== "CONFIRM" ||
			Object.keys(message).length !== 3 ||
			!pending ||
			pending.id !== id ||
			pending.nonce !== nonce
		)
			throw Error("INVALID");
		pending = null;
		confirms++;
		const ack = { type: "ACK", id, nonce };
		if (mode === "ACK_ID") return { ...ack, id: crypto.randomUUID() };
		if (mode === "ACK_NONCE") return { ...ack, nonce: crypto.randomUUID() };
		if (mode === "ACK_LOST") throw Error("LOST");
		if (mode === "TIMEOUT") await new Promise((r) => setTimeout(r, 2200));
		if (mode === "BUSY_CONFIRM" && confirms === 2)
			await new Promise((r) => setTimeout(r, 1200));
		return ack;
	}
	async stop() {
		stops++;
		if (this.env.MODE === "SLOW_STOP")
			await new Promise((resolve) => setTimeout(resolve, 750));
		return confirmed(this.env.MODE === "STOP_LOST" ? "FAILED" : "STOPPED");
	}
	stats() {
		return { launches, pulses: ids.size, confirms, stops };
	}
}
