import { boundedRelease } from "./control-limit.mjs";
import { enginePort } from "./engine.mjs";
import { check, endpoint } from "./wire.mjs";

// Readiness is an empty denial, never a successful engine command. Retry only
// connection failures; an unexpected answer is evidence of a wrong service.
async function emptyDenial(response, signal) {
	const reader = response.body?.getReader();
	const cancel = () => {
		void reader?.cancel().catch(() => {});
	};
	signal.addEventListener("abort", cancel, { once: true });
	try {
		signal.throwIfAborted();
		check(
			response.status === 403 &&
				!response.redirected &&
				!response.headers.has("content-encoding") &&
				Number(response.headers.get("content-length") ?? 0) === 0,
		);
		if (reader)
			for (;;) {
				const { done, value } = await reader.read();
				signal.throwIfAborted();
				if (done) break;
				check(value.byteLength === 0);
			}
	} catch (error) {
		cancel();
		throw error;
	} finally {
		signal.removeEventListener("abort", cancel);
		reader?.releaseLock();
	}
}
export function launchQualification(container, state, now, signal) {
	const until = state.startedAt + 30000;
	function guard(life) {
		life.throwIfAborted();
		const t = now();
		check(Number.isSafeInteger(t) && t >= state.at && t < until, "EXPIRED");
		return t;
	}
	return boundedRelease(
		until - now(),
		async (life) => {
			const image = container.images?.base;
			check(
				image && container.running === false && state.phase === "starting",
				"INVALID_CONFIG",
			);
			check(guard(life) < state.probeAt + 90000, "EXPIRED");
			container.start({ image, instance: "standard-2", enableInternet: false });
			guard(life);
			await container.setInactivityTimeout(90000);
			guard(life);
			const port = container.getTcpPort(8080);
			for (let attempts = 1; attempts <= 30; attempts++) {
				guard(life);
				check(container.running === true, "UNCERTAIN");
				let response;
				try {
					response = await port.fetch(endpoint, {
						method: "GET",
						redirect: "error",
						credentials: "omit",
						signal: life,
					});
				} catch {
					guard(life);
					if (attempts === 30) throw Error("UNCERTAIN");
					await new Promise((resolve) => setTimeout(resolve, 1000));
					continue;
				}
				await emptyDenial(response, life);
				const at = guard(life);
				check(container.running === true, "UNCERTAIN");
				return { type: "READY", at, attempts, status: 403, bytes: 0 };
			}
		},
		signal,
	);
}

// Only the owner holds the power to destroy the instance. The synthetic
// segment receives the existing private POST capability, not a lifecycle API.
export function qualificationPort(container, guard) {
	const port = enginePort(container);
	return {
		request(url, init) {
			guard();
			return port.request(url, init);
		},
	};
}
