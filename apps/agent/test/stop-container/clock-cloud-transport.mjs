const limit = 2 * 1024 * 1024;
async function decode(response) {
	if (response.status !== 200 || !response.body) throw Error("UNCERTAIN");
	if (
		Number(response.headers.get("content-length")) > limit ||
		response.headers.has("content-encoding")
	)
		throw Error("INVALID_FRAME");
	let size = 0,
		text = "";
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	try {
		for await (const chunk of response.body) {
			size += chunk.byteLength;
			if (size > limit) throw Error();
			text += decoder.decode(chunk, { stream: true });
		}
		text += decoder.decode();
		const data = JSON.parse(text);
		if (JSON.stringify(data) !== text) throw Error();
		return data;
	} catch {
		throw Error("INVALID_FRAME");
	}
}

// One request at a time; the request containing ACK n pulls response n+1.
// This also bounds a transport which ignores AbortSignal.
export async function driveClockCloud(store, session, port) {
	const deadline = Date.now() + 1200000;
	let seq = 0,
		started = false,
		fault = null;
	async function request(path, body) {
		const stop = path === "destroy";
		const ms = stop
			? 10000
			: Math.min(
					deadline - Date.now(),
					path === "launch" ? 30000 : path === "health" ? 5000 : 270000,
				);
		if (ms <= 0) throw Error("EXPIRED");
		const controller = new AbortController();
		let timer;
		const pending = new Promise((_, reject) => {
			timer = setTimeout(() => {
				controller.abort();
				reject(Error("EXPIRED"));
			}, ms);
		});
		try {
			const response = port.fetch(`http://local/${path}`, {
				method: path === "health" ? "GET" : "POST",
				redirect: "error",
				signal: controller.signal,
				body,
			});
			return await Promise.race([pending, response.then(decode)]);
		} finally {
			clearTimeout(timer);
		}
	}
	await store.reserve(session);
	try {
		started = true;
		if ((await request("launch")).started !== true) throw Error("UNCERTAIN");
		const runtime = await request("health");
		await store.ready(runtime);
		let frame = await request("start");
		while (frame.kind !== "SEAL") {
			const ack = await store.accept(frame);
			seq = ack.seq;
			const body = JSON.stringify(ack);
			if (new TextEncoder().encode(body).length > 4096)
				throw Error("INVALID_FRAME");
			frame = await request("next", body);
		}
		if (Date.now() >= deadline) throw Error("EXPIRED");
		await store.seal(frame);
	} catch (error) {
		fault = [
			"INCOMPLETE",
			"INVALID_FRAME",
			"INVALID_TIME",
			"INVALID_SEQUENCE",
			"INVALID_JOURNAL",
			"EXPIRED",
			"MISMATCH",
			"STOP",
		].includes(error.message)
			? error.message
			: "UNCERTAIN";
	} finally {
		if (started) {
			try {
				if ((await request("destroy")).destroyed !== true)
					fault = "SHUTDOWN_FAILED";
			} catch {
				fault = "SHUTDOWN_FAILED";
			}
		}
	}
	if (!fault && Date.now() >= deadline) fault = "EXPIRED";
	const state = fault ? await store.fail(fault) : await store.stopped();
	return { code: state.code, seq };
}
