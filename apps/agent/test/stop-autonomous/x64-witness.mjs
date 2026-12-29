// One closed diagnostic per instance, only on the synthetic bench. Never
// serialize an exception or let a logging failure delay the independent STOP.
export function x64Refusal() {
	let reported = false;
	return (reason) => {
		if (reported) return;
		reported = true;
		const code = [
			"ALARM_COMMIT",
			"PULSE_FORMAT",
			"PULSE_IDENTITY",
			"PULSE_CHALLENGE",
			"PULSE_CLOCK",
			"PULSE_EXPIRED",
			"PULSE_CONFIRM",
			"WATCH_LOST",
			"STEP",
			"STOP",
		].includes(reason)
			? reason
			: "UNCERTAIN";
		try {
			console.log(JSON.stringify({ event: "X64_REFUSAL", code }));
		} catch {}
	};
}

// Count actual private port calls, never journal events. No frames, IDs or
// responses leave the adapter. A missing trace is not a successful receipt.
export function x64Witness(container) {
	if (!container) return container;
	let starts = 0,
		requests = 0,
		replies = 0;
	return {
		get running() {
			return container.running;
		},
		get images() {
			return container.images;
		},
		start(options) {
			container.start(options);
			starts++;
		},
		setInactivityTimeout(ms) {
			return container.setInactivityTimeout(ms);
		},
		getTcpPort(number) {
			const port = container.getTcpPort(number);
			return {
				async fetch(url, init) {
					const post = init.method === "POST";
					if (post) requests++;
					const response = await port.fetch(url, init);
					if (post && response.status === 200) replies++;
					return response;
				},
			};
		},
		async destroy() {
			await container.destroy();
			console.log(
				JSON.stringify({
					event: "X64_PORT",
					starts,
					requests,
					replies,
					stopped: container.running === false,
				}),
			);
		},
	};
}
