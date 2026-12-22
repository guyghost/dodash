import {
	createPaperStopContinuity,
	nextPaperStopContinuitySlot,
} from "@dodash/models";

// No timer: the caller supplies a single bounded frame for the scheduled slot.
export function createContinuityFeed(productId) {
	const actor = createPaperStopContinuity(productId).start();
	const state = () => actor.getSnapshot().context.relay;
	const next = () => nextPaperStopContinuitySlot(state());
	let pending = null;
	function cancel() {
		const old = pending;
		pending = null;
		old?.controller.abort();
	}
	function publish(event) {
		if (event.type !== "PUBLISH") throw Error("INVALID_PUBLICATION");
		const revision = state().revision;
		// A started request owns its slot, even if cancelled exactly at publication.
		// Account for it under the outgoing revision before advancing either grid.
		if (pending && event.revision !== revision)
			actor.send({ type: "MISS", productId, revision, slotAt: pending.slotAt });
		actor.send(event);
		if (state().revision !== revision || state().status === "failed") cancel();
		return state();
	}
	async function sample(slotAt, read) {
		if (
			pending ||
			slotAt === null ||
			next() !== slotAt ||
			state().status !== "watching"
		)
			return "SKIPPED";
		const controller = new AbortController();
		pending = { controller, slotAt };
		const { signal } = controller;
		const identity = { productId, revision: state().revision, slotAt };
		try {
			let frame;
			try {
				const cancelled = new Promise((resolve) =>
					signal.addEventListener("abort", () => resolve(null), { once: true }),
				);
				frame = await Promise.race([read({ ...identity, signal }), cancelled]);
			} catch {
				frame = null;
			}
			if (signal.aborted || pending?.controller !== controller)
				return "DISCARDED";
			actor.send(
				frame
					? {
							type: "BOOK",
							...identity,
							sentAt: frame.sentAt,
							receivedAt: frame.receivedAt,
							raw: frame.raw,
						}
					: { type: "MISS", ...identity },
			);
			return state().code;
		} finally {
			if (pending?.controller === controller) pending = null;
		}
	}
	function stop() {
		actor.send({ type: "HALT" });
		cancel();
		actor.stop();
	}
	return { state, next, publish, sample, stop };
}
