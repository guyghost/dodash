import { computeRelayCandidate } from "./paper-stop-market-relay-engine.mjs";

// One frozen BEGIN and one result. Never open the journal in this process.
if (process.send && typeof globalThis.fetch === "undefined") {
	process.once("message", async ({ events, connector }) => {
		try {
			// once() drops the IPC reference before asynchronous Tau work starts.
			process.channel.ref();
			process.send({ started: String(process.hrtime.bigint()) });
			const step = await computeRelayCandidate(events, connector);
			await new Promise((resolve, reject) => {
				process.send(
					{ finished: String(process.hrtime.bigint()), step },
					(err) => (err ? reject(err) : resolve()),
				);
			});
		} catch {
			process.exitCode = 1;
		} finally {
			process.disconnect();
		}
	});
} else process.exitCode = 1;
