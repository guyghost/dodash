import { boundedRelease, withinRelease } from "./control-limit.mjs";

// Only short SQLite transitions belong here. The DO input gate prevents a
// delivered alarm from consuming its own timestamp during sync(). The local
// queue also orders continuations already inside the object (and test ports).
// A failed commit poisons the queue: only the independent STOP path may write.
export function earlyAlarmCommit(ctx, storage, life) {
	let tail = Promise.resolve();
	return (transition, window) => {
		const expires = window?.expires ?? performance.now() + 2000;
		async function commit() {
			// Don't throw out of blockConcurrencyWhile: workerd would reset the
			// object instead of letting the caller persist the veto and clean up.
			try {
				const remaining = Math.ceil(expires - performance.now());
				const value = await boundedRelease(
					remaining,
					async (signal) => {
						function active() {
							window?.read();
							if (
								life.aborted ||
								!withinRelease(signal) ||
								performance.now() >= expires
							)
								throw Error("UNCERTAIN");
						}
						async function schedule(due) {
							active();
							await storage.setAlarm(due);
							// A delayed port can complete *after* STOP deleted the alarm.
							if (life.aborted || signal.aborted) {
								await storage.deleteAlarm();
								await storage.sync();
								throw Error("STOP");
							}
							active();
							await storage.sync();
							active();
							const installed = await storage.getAlarm();
							active();
							if (installed !== due) throw Error("UNCERTAIN");
						}
						active();
						const result = await transition({ active, schedule });
						active();
						return result;
					},
					life,
				);
				return { value };
			} catch {
				return null;
			}
		}
		const pending = tail.then(async () => {
			life.throwIfAborted();
			const outcome = ctx.blockConcurrencyWhile
				? await ctx.blockConcurrencyWhile(commit)
				: await commit();
			if (!outcome || life.aborted) throw Error("UNCERTAIN");
			return outcome.value;
		});
		tail = pending;
		return pending;
	};
}
