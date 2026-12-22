// A deterministic response queue, not a network adapter. Outcomes are created
// only after the journal has committed RESERVE; ties settle before new sends.
export function autonomyTransport(a, index, missing) {
	const lost = index === missing;
	const latency =
		a.kind === "CANDLE"
			? 250 + ((index * 157) % 2500)
			: 25 + ((index * 73) % 1200);
	return {
		type: "RESULT",
		index,
		now: lost ? a.slotAt + 2000 : a.sendAt + latency,
		outcome: lost ? "UNAVAILABLE" : "OK",
	};
}
export function simulateAutonomy(
	journal,
	source,
	limit = source.plan.length,
	transport = autonomyTransport,
) {
	const { plan, missing } = source;
	let { state } = journal.snapshot();
	if (state.status !== "running" || state.inFlight.length)
		throw Error("NOT_RESUMABLE");
	if (!Number.isInteger(limit) || limit < state.cursor || limit > plan.length)
		throw Error("INVALID_LIMIT");
	const queue = [];
	while (state.cursor < limit || queue.length) {
		const index = state.cursor;
		const a = plan[index];
		if (queue.length && (index >= limit || queue[0].now <= a.sendAt)) {
			state = journal.append(queue.shift());
		} else {
			state = journal.append({ type: "RESERVE", index, now: a.sendAt });
			if (state.code !== "RESERVED" || !state.inFlight.includes(index))
				throw Error(state.code);
			queue.push(transport(a, index, missing));
			queue.sort((a, b) => a.now - b.now || a.index - b.index);
		}
		if (state.status !== "running") throw Error(state.code);
	}
	if (limit === plan.length) {
		state = journal.append({ type: "FINISH", now: state.lastAt });
		if (state.status !== "ended") throw Error(state.code);
	}
	return state;
}
