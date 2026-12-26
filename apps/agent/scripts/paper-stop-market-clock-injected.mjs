import { computeRelayCandidate } from "./paper-stop-market-relay-engine.mjs";
import { T } from "./paper-stop-market-relay-fixture.mjs";

// Test driver only. Real C steps and SQLite, virtual timer and delivery queue.
export function clockSimulation({ firstDelivery = 365050, fault = null } = {}) {
	let now = T + 73205,
		pending = null,
		cleaned = 0,
		reads = 0,
		early = true,
		commitReads = 0;
	async function advance(target) {
		now = target;
		if (pending && now >= pending.deliveredAt) {
			const { resolve, events, connector, launchedAt, deliveredAt } = pending;
			pending = null;
			if (fault === "disconnect") return resolve({ ok: false });
			const workerAt = launchedAt + 40,
				startedAt = workerAt + (launchedAt >= T + 660000 ? 12000 : 0);
			const step = await computeRelayCandidate(events, connector);
			resolve({
				ok: true,
				step,
				launchedAt,
				workerAt,
				startedAt,
				finishedAt: deliveredAt - 10,
				deliveredAt,
			});
		}
	}
	return {
		elapse: (milliseconds) => advance(now + milliseconds),
		sample() {
			if (now === T + 75000 && fault === "late-send" && ++commitReads === 3)
				now += 501;
			return {
				now,
				civil: now + (fault === "drift" && now >= T + 75000 ? 1001 : 0),
			};
		},
		async wait(dueAt) {
			if (early) {
				early = false;
				return advance(dueAt - 2);
			}
			await advance(Math.min(dueAt, pending?.deliveredAt ?? Infinity));
		},
		launch(events, connector) {
			const d = Promise.withResolvers();
			const deliveredAt =
				fault === "expiry"
					? Infinity
					: T + (now < T + 600000 ? firstDelivery : 674000);
			pending = {
				events,
				connector,
				deliveredAt,
				launchedAt: now,
				resolve: d.resolve,
			};
			return {
				launchedAt: now,
				done: d.promise,
				cancel: async () => {
					cleaned++;
					d.resolve({ ok: false });
				},
			};
		},
		transport() {
			reads++;
			return advance(now + (fault === "timeout" ? 2001 : 100));
		},
		counts: () => ({ reads, cleaned }),
	};
}
