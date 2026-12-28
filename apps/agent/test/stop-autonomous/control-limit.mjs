// A long synchronous SQLite scan may delay delivery of the abort timer. Signed
// proof checks must also consult the original monotonic deadline, not restart it.
const deadlines = new WeakMap();
export function withinRelease(signal) {
	return !signal.aborted && performance.now() < deadlines.get(signal);
}

// An injected port may ignore cancellation or never settle. Revoke its signal
// at the bound and stop waiting; never use a late result as confirmation.
export async function boundedRelease(ms, run, parent) {
	if (!Number.isSafeInteger(ms) || ms <= 0) throw Error("EXPIRED");
	const controller = new AbortController();
	deadlines.set(controller.signal, performance.now() + ms);
	const cancel = () => controller.abort();
	if (parent?.aborted) throw Error("STOP");
	parent?.addEventListener("abort", cancel, { once: true });
	const limit = new Promise((_, reject) =>
		controller.signal.addEventListener(
			"abort",
			() => reject(Error(parent?.aborted ? "STOP" : "EXPIRED")),
			{ once: true },
		),
	);
	const timer = setTimeout(cancel, ms);
	try {
		return await Promise.race([limit, run(controller.signal)]);
	} finally {
		deadlines.delete(controller.signal);
		clearTimeout(timer);
		parent?.removeEventListener("abort", cancel);
	}
}
