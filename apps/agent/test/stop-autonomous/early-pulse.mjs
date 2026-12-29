// Only the private qualification channel. No timestamps cross the binding.
const token = (value) =>
	typeof value === "string" &&
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
		value,
	);

export function pulseFrame(message, type) {
	const keys = type === "PREPARE" ? ["type", "id"] : ["type", "id", "nonce"];
	if (
		message?.type !== type ||
		Object.getPrototypeOf(message) !== Object.prototype
	)
		return false;
	// workerd attaches a disposer to RPC results, not to the sent payload.
	const dispose =
		(type === "CHALLENGE" || type === "ACK") &&
		Object.getOwnPropertyDescriptor(message, Symbol.dispose);
	const transport =
		dispose && !dispose.enumerable && typeof dispose.value === "function";
	return (
		Reflect.ownKeys(message).length === keys.length + (transport ? 1 : 0) &&
		keys.every((key) => Object.hasOwn(message, key)) &&
		token(message.id) &&
		(type === "PREPARE" || token(message.nonce))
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
