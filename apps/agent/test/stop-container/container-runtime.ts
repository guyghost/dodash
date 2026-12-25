import type { RestoreTrace } from "./restore-transfer.js";

function trace(event: "START_REQUESTED" | "READY") {
	console.log(JSON.stringify({ event, at: Date.now() }));
}
// Cancellation alone is insufficient if a container API ignores the signal.
export async function bounded<T>(
	ms: number,
	run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const promise = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(Error("TIMEOUT"));
		}, ms);
	});
	try {
		return await Promise.race([run(controller.signal), promise]);
	} finally {
		clearTimeout(timer);
	}
}
export async function runContainer(
	container: Container,
	signal: AbortSignal,
	request?: {
		revision: 12 | 13 | 14;
		body: string | undefined;
		trace: RestoreTrace;
		trial?:
			| {
					observe<T>(
						send: () => Promise<Response>,
						signal: AbortSignal,
						receive: (response: Response) => Promise<T>,
					): Promise<T>;
			  }
			| undefined;
	},
) {
	request?.trace.mark("START");
	if (container.running) throw Error("ALREADY_RUNNING");
	trace("START_REQUESTED");
	container.start({ enableInternet: false });
	await container.setInactivityTimeout(270000);
	request?.trace.mark("HEALTH");
	const port = container.getTcpPort(8080);
	const options = { signal, redirect: "error" as const };
	// The TCP listener may not exist during startup. Only GET is retryable.
	for (let i = 0; ; i++) {
		signal.throwIfAborted();
		let response: Response;
		try {
			response = await port.fetch("http://localhost:8080/health", {
				...options,
				method: "GET",
			});
		} catch {
			if (signal.aborted || i === 29) throw Error("NOT_READY");
			await new Promise((resolve) => setTimeout(resolve, 1000));
			continue;
		}
		if (response.status !== 200 || (await response.text()) !== "ok")
			throw Error("INVALID_HEALTH");
		trace("READY");
		break;
	}
	signal.throwIfAborted();
	request?.trace.mark("POST", {
		bytes:
			request.body === undefined
				? 0
				: new TextEncoder().encode(request.body).length,
	});
	const send = () =>
		port.fetch(`http://localhost:8080/${request?.revision ?? "probe"}`, {
			...options,
			method: "POST",
			...(request?.body === undefined ? {} : { body: request.body }),
		});
	if (request?.trial)
		return request.trial.observe(send, signal, (r) =>
			request.trace.receive(r, signal),
		);
	const response = await send();
	if (request) return request.trace.receive(response, signal);
	if (response.status !== 200) throw Error("INVALID_RESPONSE");
	return response.json<unknown>();
}
