import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { computeRelayCandidate } from "./paper-stop-market-relay-engine.mjs";
import { T } from "./paper-stop-market-relay-fixture.mjs";

// A timer wake is not proof of elapsed time. Round the remaining wait up and
// check the monotone clock again before any native work can begin.
export async function waitClockDependency(worker) {
	const deadline = worker + 12_000_000_000n;
	for (;;) {
		const remaining = deadline - process.hrtime.bigint();
		if (remaining <= 0n) return;
		await sleep(Number((remaining + 999_999n) / 1_000_000n));
	}
}
async function run({ events, connector }) {
	const delayed = events.at(-1)?.now === T + 660000;
	const worker = process.hrtime.bigint();
	if (delayed) await waitClockDependency(worker);
	const started = process.hrtime.bigint();
	const step = await computeRelayCandidate(events, connector);
	const finished = process.hrtime.bigint();
	await new Promise((resolve, reject) => {
		process.send({ worker, started, finished, step }, (error) =>
			error ? reject(error) : resolve(),
		);
	});
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	if (!process.send || typeof globalThis.fetch !== "undefined")
		process.exitCode = 1;
	else {
		const lost = () => process.exit(1);
		process.once("disconnect", lost);
		process.once("message", async (message) => {
			try {
				process.channel.ref();
				await run(message);
			} catch {
				process.exitCode = 1;
			} finally {
				process.off("disconnect", lost);
				if (process.connected) process.disconnect();
			}
		});
	}
}
