import {
	isRestoreBootId,
	resolveStopMarketClockRemoteTick,
} from "@dodash/models";

const base = "http://localhost:8080/";
const limit = 2 * 1024 * 1024;
const encoder = new TextEncoder();
function requireThat(ok, code = "INVALID_SEQUENCE") {
	if (!ok) throw Error(code);
}

// A platform RPC can ignore AbortSignal. Never authorize another effect on
// that basis: settle the caller, abort what is cancellable and fence late work.
async function bounded(ms, signal, work) {
	requireThat(ms > 0, "EXPIRED");
	const controller = new AbortController();
	const gate = Promise.withResolvers();
	const stop = () => {
		gate.reject(Error("EXPIRED"));
		controller.abort();
	};
	signal?.addEventListener("abort", stop, { once: true });
	const timer = setTimeout(stop, ms);
	try {
		requireThat(!signal?.aborted, "EXPIRED");
		return await Promise.race([gate.promise, work(controller.signal)]);
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", stop);
	}
}
// Also used by the independent shutdown path, without admission checks, a
// working transport, a live scheduled RPC or any remaining work budget.
export async function destroyClockRemote(container) {
	try {
		await bounded(9000, null, () => container.destroy());
		requireThat(container.running === false);
	} catch {
		throw Error("SHUTDOWN_FAILED");
	}
}
function pause(signal) {
	return new Promise((resolve, reject) => {
		function cancel() {
			clearTimeout(timer);
			reject(Error("EXPIRED"));
		}
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", cancel);
			resolve();
		}, 1000);
		signal.addEventListener("abort", cancel, { once: true });
	});
}
async function receive(response, guard, signal) {
	requireThat(response.status === 200 && response.body, "UNCERTAIN");
	const reader = response.body.getReader();
	const stop = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", stop, { once: true });
	try {
		requireThat(
			!response.headers.has("content-encoding") &&
				Number(response.headers.get("content-length")) <= limit,
			"INVALID_FRAME",
		);
		const parts = [];
		let size = 0;
		for (;;) {
			guard();
			const { done, value } = await reader.read();
			guard();
			if (done) break;
			size += value.byteLength;
			requireThat(size <= limit, "INVALID_FRAME");
			parts.push(value);
		}
		const data = new Uint8Array(size);
		let offset = 0;
		for (const part of parts) {
			data.set(part, offset);
			offset += part.byteLength;
		}
		return data;
	} catch (error) {
		stop();
		throw error;
	} finally {
		signal.removeEventListener("abort", stop);
		reader.releaseLock();
	}
}
function validateAck(body, bootId, posts) {
	requireThat(
		typeof body === "string" && encoder.encode(body).length <= 4096,
		"INVALID_FRAME",
	);
	try {
		const { digest } = JSON.parse(body);
		requireThat(
			typeof digest === "string" &&
				/^[a-f0-9]{64}$/.test(digest) &&
				body ===
					JSON.stringify({ session: "P2.1x-v1", bootId, seq: posts, digest }),
		);
	} catch {
		throw Error("INVALID_FRAME");
	}
}

// Only the checkpoint image returns an outer envelope. Decode just the last
// response, after enforcing the same 2 MiB bound as every ordinary frame.
function unwrap(bytes) {
	try {
		const text = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(bytes);
		const { frame, checkpoint } = JSON.parse(text);
		requireThat(
			frame?.kind === "SEAL" &&
				frame.seq === 250 &&
				checkpoint &&
				typeof checkpoint === "object" &&
				!Array.isArray(checkpoint) &&
				encoder.encode(JSON.stringify(checkpoint)).length <= 4096 &&
				JSON.stringify({ frame, checkpoint }) === text,
		);
		return { frame, checkpoint };
	} catch {
		throw Error("INVALID_FRAME");
	}
}
export function createClockRemotePort(
	container,
	{ minute, scheduledTime, check, now = Date.now, startIdentity },
) {
	const admittedAt = (t) =>
		resolveStopMarketClockRemoteTick(String(minute), scheduledTime, t) ===
		"ADMIT";
	requireThat(
		Number.isSafeInteger(minute) &&
			admittedAt(scheduledTime) &&
			typeof check === "function",
		"INVALID_CONFIG",
	);
	const until = minute + 810000;
	let checkpoint = null;
	let starts = 0,
		health = 0,
		posts = 0,
		startedAt = null,
		port,
		ready,
		bootId,
		last = scheduledTime;
	let failed = false,
		destroyed = false,
		closing,
		active;
	const life = new AbortController();
	const stats = () => ({
		starts,
		startedAt,
		health,
		posts,
		destroyed,
		inFlight: !!active,
	});
	function guard(signal, deadline = until) {
		requireThat(!failed && !life.signal.aborted && !signal?.aborted, "EXPIRED");
		requireThat(check() !== false, "STOP");
		const t = now();
		requireThat(
			Number.isSafeInteger(t) && t >= last && t < deadline,
			"EXPIRED",
		);
		last = t;
		return t;
	}
	function destroy() {
		if (!closing) {
			life.abort();
			closing = destroyClockRemote(container).then(() => {
				destroyed = true;
			});
		}
		return closing;
	}
	// Finish startup (including the repeatable GET) within the launch budget.
	// The next local /health request consumes that one buffered response.
	async function launch(signal) {
		requireThat(starts === 0 && container.running === false);
		const t = guard(signal);
		requireThat(admittedAt(t), "EXPIRED");
		startedAt = t;
		starts++;
		container.start({ enableInternet: false });
		const deadline = startedAt + 30000;
		const live = () => guard(signal, deadline);
		live();
		await container.setInactivityTimeout(270000);
		live();
		port = container.getTcpPort(8080);
		let response;
		for (;;) {
			live();
			health++;
			try {
				response = await port.fetch(`${base}health`, {
					method: "GET",
					redirect: "error",
					signal,
				});
				break;
			} catch {
				live();
				requireThat(health < 30, "UNCERTAIN");
				await pause(signal);
			}
		}
		live();
		ready = await receive(response, live, signal);
		return Response.json({ started: true });
	}
	async function exchange(path, body, signal) {
		guard(signal);
		if (path === "launch") return launch(signal);
		requireThat(starts === 1 && container.running === true);
		if (path === "health") {
			guard(signal, startedAt + 30000);
			requireThat(ready);
			const bytes = ready;
			ready = null;
			const runtime = JSON.parse(
				new TextDecoder("utf-8", { fatal: true }).decode(bytes),
			);
			requireThat(
				runtime?.node === "22.23.3" &&
					runtime.platform === "linux" &&
					runtime.arch === "x64" &&
					isRestoreBootId(runtime.bootId) &&
					Object.keys(runtime).length === 4,
				"INVALID_FRAME",
			);
			bootId = runtime.bootId;
			return new Response(bytes);
		}
		requireThat(
			bootId && posts < 250 && path === (posts === 0 ? "start" : "next"),
		);
		if (posts > 0) validateAck(body, bootId, posts);
		else if (startIdentity) {
			const identity = startIdentity();
			requireThat(
				identity?.object === "P2.1y2-v1" &&
					identity.at === minute &&
					identity.bootId === bootId,
				"INVALID_FRAME",
			);
			const { object, at, version, image } = identity;
			body = JSON.stringify({ object, at, version, image, bootId });
			requireThat(encoder.encode(body).length <= 4096, "INVALID_FRAME");
		}
		guard(signal);
		posts++;
		const response = await port.fetch(`${base}${path}`, {
			method: "POST",
			redirect: "error",
			signal,
			body,
		});
		guard(signal);
		const bytes = await receive(response, () => guard(signal), signal);
		if (startIdentity && posts === 250) {
			const sealed = unwrap(bytes);
			checkpoint = sealed.checkpoint;
			return Response.json(sealed.frame);
		}
		return new Response(bytes);
	}
	async function fetch(url, { method, signal, body, redirect }) {
		const path = url.slice("http://local/".length);
		requireThat(
			url === `http://local/${path}` &&
				["launch", "health", "start", "next", "destroy"].includes(path) &&
				method === (path === "health" ? "GET" : "POST") &&
				redirect === "error" &&
				(path === "next" || body === undefined),
		);
		if (path === "destroy") {
			await destroy();
			return Response.json({ destroyed });
		}
		requireThat(!active && !closing && !failed);
		active = true;
		try {
			const abort = signal
				? AbortSignal.any([signal, life.signal])
				: life.signal;
			const left = until - guard(abort);
			const response = await bounded(
				Math.min(left, path === "launch" ? 30000 : 270000),
				abort,
				(s) => exchange(path, body, s),
			);
			guard(abort);
			return response;
		} catch (error) {
			failed = true;
			throw error;
		} finally {
			active = false;
		}
	}
	return { fetch, destroy, stats, checkpoint: () => checkpoint };
}
