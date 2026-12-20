import {
	createPaperAbcExperiment,
	experimentRequests,
	ABC_EXPERIMENT as grid,
	resolvePaperAbcDispatch,
} from "@dodash/models";
import { readExperimentResponses } from "../../scripts/abc-candles.mjs";
import { createExperimentReference, experimentReplies } from "./fixture.js";
import { localExperimentEffects } from "./runtime.js";
import type { ExperimentStorage } from "./storage.js";

/** Replay only: exercise the bounded HTTP reader without opening a socket. */
export async function simulateExperimentWeek(storage: ExperimentStorage) {
	const reference = await createExperimentReference();
	let now = grid.startAt - 1,
		posts = 0;
	const actor = createPaperAbcExperiment(
		localExperimentEffects(
			storage,
			() => now,
			(cursor, signal) => {
				const expected = experimentRequests(cursor)!;
				const replies = experimentReplies(cursor);
				let index = 0;
				return readExperimentResponses(
					cursor,
					signal,
					async (_url, options) => {
						if (options?.body !== JSON.stringify(expected[index]))
							throw Error("INVALID_GRID");
						posts++;
						return Response.json(replies[index++]);
					},
				);
			},
			reference,
		),
	);
	if (
		(await actor.send({ type: "PREPARE" })).code !== "READY" ||
		(await actor.send({ type: "SIMULATE" })).code !== "INIT_OK"
	)
		throw Error("INIT_FAILED");
	for (let i = 0; i < grid.count; i++) {
		const { cursor, state } = actor.snapshot();
		if (cursor !== i || state !== "waiting") throw Error("CONFLICT");
		const { dueAt } = resolvePaperAbcDispatch({
			manifest: grid,
			control: { cursor, state, stopped: false },
			now,
		});
		if (dueAt === null || dueAt <= now) throw Error("INVALID_GRID");
		now = dueAt;
		const result = await actor.send({ type: "TICK" });
		if (result.code !== "COMMIT_OK") throw Error("TICK_FAILED");
	}
	const { cursor, state } = actor.snapshot();
	if (
		state !== "ended" ||
		cursor !== grid.count ||
		posts !== grid.count * grid.products.length
	)
		throw Error("CONFLICT");
	return { state, cursor, posts };
}
