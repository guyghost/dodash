import { experimentRequests } from "@dodash/models";

// Stop even if an injected transport ignores the signal or its stream stalls.
async function readResponse(response, signal) {
	const reader = response.body?.getReader();
	if (!reader) throw Error("SOURCE_UNAVAILABLE");
	const cancel = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", cancel, { once: true });
	try {
		if (!response.ok || signal.aborted) {
			cancel();
			throw Error("SOURCE_UNAVAILABLE");
		}
		const chunks = [];
		let size = 0;
		for (;;) {
			const { value, done } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			size += value.byteLength;
			if (size > 256 * 1024) {
				cancel();
				throw Error("SOURCE_UNAVAILABLE");
			}
			if (value.byteLength) chunks.push(value);
		}
		return JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} finally {
		signal.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
}

export async function readCandleResponses(bodies, request, parent) {
	if (!bodies) throw Error("INVALID_GRID");
	const timeout = AbortSignal.timeout(30_000);
	const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
	const responses = [];
	const { promise: aborted, resolve: stop } = Promise.withResolvers();
	signal.addEventListener("abort", stop, { once: true });
	try {
		for (const body of bodies) {
			signal.throwIfAborted();
			const pending = request("https://api.hyperliquid.xyz/info", {
				method: "POST",
				headers: { "content-type": "application/json" },
				redirect: "error",
				credentials: "omit",
				signal,
				body: JSON.stringify(body),
			});
			const response = await Promise.race([pending, aborted]);
			signal.throwIfAborted();
			responses.push(await readResponse(response, signal));
			signal.throwIfAborted();
		}
		return responses;
	} catch {
		throw Error("SOURCE_UNAVAILABLE");
	} finally {
		signal.removeEventListener("abort", stop);
	}
}

export async function readExperimentResponses(cursor, signal, request) {
	if (!(signal instanceof AbortSignal) || typeof request !== "function")
		throw Error("SOURCE_UNAVAILABLE");
	return readCandleResponses(experimentRequests(cursor), request, signal);
}
