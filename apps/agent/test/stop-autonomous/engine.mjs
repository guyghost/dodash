import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { boundedRelease } from "./control-limit.mjs";
import {
	check,
	decode,
	economicErrors,
	endpoint,
	identity,
	limit,
	reply,
	wireHead,
} from "./wire.mjs";

// There is deliberately no container.start, fallback URL or ambient fetch.
// This port can only attach to an already-running, privately bound instance.
export const engineStartOptions = () =>
	Object.freeze({ enableInternet: false });
export function enginePort(container) {
	check(container?.running === true, "INVALID_CONFIG");
	const port = container.getTcpPort(8080);
	return {
		request(url, init) {
			check(
				container.running === true &&
					url === endpoint &&
					init.method === "POST" &&
					init.redirect === "error",
			);
			return port.fetch(url, init);
		},
		async destroy() {
			await container.destroy();
			check(container.running === false, "UNCERTAIN");
		},
	};
}

async function receive(response, signal) {
	const reader = response.body?.getReader();
	check(reader, "UNCERTAIN");
	const cancel = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", cancel, { once: true });
	try {
		check(
			response.status === 200 &&
				!response.redirected &&
				!response.headers.has("content-encoding") &&
				Number(response.headers.get("content-length") ?? 0) <= limit &&
				response.headers.get("content-type") === "application/json",
			"UNCERTAIN",
		);
		const parts = [];
		let size = 0;
		for (;;) {
			signal.throwIfAborted();
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			check(size <= limit);
			parts.push(value);
		}
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const part of parts) {
			bytes.set(part, offset);
			offset += part.byteLength;
		}
		return decode(bytes);
	} catch (error) {
		cancel();
		throw error;
	} finally {
		signal.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
}

export function createEngineClient(options) {
	return createLaneClient(
		options,
		wireHead(identity(options), options.generation),
		endpoint,
	);
}

// The transport is shared, but each protocol derives its own immutable identity,
// calendar, sequence and parents. No client chooses a URL from a received frame.
export function createLaneClient({ request, destroy }, head, url, onFailure) {
	check(
		typeof request === "function" && typeof destroy === "function",
		"INVALID_CONFIG",
	);
	const life = new AbortController();
	let closing, candidateHeaders;
	function close() {
		if (!closing) {
			life.abort();
			closing = boundedRelease(9000, destroy).catch(() => {
				throw Error("UNCERTAIN");
			});
		}
		return closing;
	}
	async function call(kind, input) {
		check(!life.signal.aborted, "STOP");
		try {
			const frame = head.reserve(
				kind,
				kind === "PUBLISH" ? digest(input) : structuredClone(input),
			);
			const body = JSON.stringify(frame);
			check(new TextEncoder().encode(body).length <= limit, "INVALID_SOURCE");
			// Headers acknowledge dispatch, never completion. A BOOK can pass
			// the pending computation without racing the server's sequence check.
			if (kind === "CANDIDATE") candidateHeaders = Promise.withResolvers();
			const headers = candidateHeaders;
			const envelope = await boundedRelease(
				kind === "CANDIDATE" ? 50000 : 2000,
				async (signal) => {
					if (kind === "BOOK" && headers) await headers.promise;
					signal.throwIfAborted();
					let response;
					try {
						response = await request(url, {
							method: "POST",
							redirect: "error",
							credentials: "omit",
							headers: { "content-type": "application/json" },
							body,
							signal,
						});
					} catch {
						// An arbitrary transport exception is not an economic verdict.
						throw Error("UNCERTAIN");
					}
					if (kind === "CANDIDATE") headers.resolve();
					return receive(response, signal);
				},
				life.signal,
			);
			check(!life.signal.aborted, "STOP");
			const { result, code } = envelope;
			check(
				JSON.stringify(envelope) === JSON.stringify(reply(frame, result, code)),
			);
			if (code !== null)
				throw Error(economicErrors.has(code) ? code : "MISMATCH");
			const value =
				kind === "BOOK" && result?.unchanged ? head.unchanged(result) : result;
			head.accept(frame, value);
			return value;
		} catch (error) {
			onFailure?.();
			void close().catch(() => {});
			throw Error(
				economicErrors.has(error?.message) ? error.message : "UNCERTAIN",
			);
		} finally {
			if (kind === "CANDIDATE") {
				candidateHeaders?.resolve();
				candidateHeaders = null;
			}
		}
	}
	return {
		candidate: (batch) => call("CANDIDATE", batch),
		book: (quote) => call("BOOK", quote),
		publish: (step) => call("PUBLISH", step),
		parent: head.parent,
		matches: (state) => !life.signal.aborted && head.matches(state),
		close,
	};
}
