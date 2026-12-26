import { setTimeout as sleep } from "node:timers/promises";
import { clockCandidateJob } from "./paper-stop-market-clock-job.mjs";
import { T } from "./paper-stop-market-relay-fixture.mjs";

export function marketClockEffects() {
	const base = T + 73205;
	const originNs = process.hrtime.bigint();
	const civil = Date.now();
	function sample() {
		return {
			now: base + Number((process.hrtime.bigint() - originNs) / 1000000n),
			civil: base + Date.now() - civil,
		};
	}
	return {
		sample,
		launch: (events, connector) =>
			clockCandidateJob(events, connector, originNs),
		async wait(dueAt, job, signal) {
			const delay = dueAt - sample().now;
			if (delay <= 0 || signal.aborted) return;
			const timer = new AbortController();
			try {
				const tick = sleep(delay, null, {
					signal: AbortSignal.any([signal, timer.signal]),
				});
				if (job) await Promise.race([tick, job.done]);
				else await tick;
			} catch (error) {
				if (!signal.aborted) throw error;
			} finally {
				timer.abort();
			}
		},
	};
}
