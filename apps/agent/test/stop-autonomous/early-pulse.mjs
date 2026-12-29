import { exactFrame, validToken } from "./early-closure.mjs";

// Only the private qualification pulse. No timestamps cross this RPC.
export function pulseFrame(message, type) {
	const keys = type === "PREPARE" ? ["type", "id"] : ["type", "id", "nonce"];
	return (
		exactFrame(message, keys, type === "CHALLENGE" || type === "ACK") &&
		message.type === type &&
		validToken(message.id) &&
		(type === "PREPARE" || validToken(message.nonce))
	);
}

// Each peer starts its own window, bounded also by its *previous* watchdog.
// A delayed timer cannot make an expired reply valid, even after a sync write.
export function pulseWindow(now, stamp, deadline, reject) {
	const origin = performance.now();
	let last = stamp;
	const start = now();
	const until = Math.min(start + 2000, deadline);
	const limit = until - start;
	const expires = origin + limit;
	const window = { read, expires, limit, onReject: reject };
	function read(at = now()) {
		if (!Number.isSafeInteger(at) || at < last) window.onReject("PULSE_CLOCK");
		if (at >= until || performance.now() >= expires)
			window.onReject("PULSE_EXPIRED");
		last = at;
		return at;
	}
	read(start);
	return window;
}

// Between the two calls at most the step already in flight can finish.
export function pulseProgress(before, after) {
	if (before.steps === after.steps)
		return (
			before.phase === after.phase ||
			(before.phase === "QUEUED" && after.phase === "BUSY")
		);
	return (
		(before.phase === "QUEUED" || before.phase === "BUSY") &&
		after.steps === before.steps + 1 &&
		after.phase === (after.steps === 288 ? "STOP_READY" : "WAIT")
	);
}
