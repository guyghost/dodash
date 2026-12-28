import { boundedRelease } from "./control-limit.mjs";
import { createEarlyEngines, earlyEnginePort } from "./early-engine.mjs";
import { earlyEndpoint } from "./early-engine-wire.mjs";
import { check } from "./wire.mjs";

// A standby instance is never adopted. Only the owner may start, observe or
// destroy its own container. Readiness is an empty denial, not a financial RPC.
export function earlyContainer(container, beforeCall) {
	let closing;
	const stopped = () => container?.running === false;
	function destroy() {
		closing ??= boundedRelease(9000, async () => {
			if (!stopped()) await container.destroy();
			check(stopped(), "UNCERTAIN");
		});
		return closing;
	}
	async function openEngines(identity, parent) {
		parent.throwIfAborted();
		if (closing) await closing;
		parent.throwIfAborted();
		check(stopped() && container.images?.base, "INVALID_CONFIG");
		closing = null;
		try {
			return await boundedRelease(
				30000,
				async (signal) => {
					beforeCall();
					container.start({
						image: container.images.base,
						instance: "standard-4",
						enableInternet: false,
					});
					await container.setInactivityTimeout(660000);
					const port = container.getTcpPort(8080);
					for (let i = 0; i < 30; i++) {
						signal.throwIfAborted();
						check(container.running === true, "UNCERTAIN");
						beforeCall();
						let response;
						try {
							response = await port.fetch(earlyEndpoint, {
								method: "GET",
								credentials: "omit",
								redirect: "error",
								signal,
							});
						} catch {
							await new Promise((resolve) => setTimeout(resolve, 1000));
							continue;
						}
						check(
							response.status === 403 &&
								!response.redirected &&
								!response.headers.has("content-encoding") &&
								Number(response.headers.get("content-length") ?? 0) === 0,
						);
						if (response.body) {
							const reader = response.body.getReader();
							try {
								check((await reader.read()).done);
							} finally {
								await reader.cancel();
							}
						}
						signal.throwIfAborted();
						const rpc = earlyEnginePort(container);
						return createEarlyEngines({
							...identity,
							request(url, init) {
								beforeCall();
								return rpc.request(url, init);
							},
							destroy,
						});
					}
					throw Error("EXPIRED");
				},
				parent,
			);
		} catch (error) {
			await destroy();
			throw error;
		}
	}
	return { stopped, destroy, openEngines };
}
