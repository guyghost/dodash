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
