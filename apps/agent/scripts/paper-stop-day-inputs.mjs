import { isDeepStrictEqual as same } from "node:util";

export async function applyDayInputs(
	stepPaperAbcBook,
	previous,
	batch,
	inputs,
) {
	const cursor = previous?.revision ?? 0;
	for (const { productId, candles } of batch.series) {
		if (
			(previous && !same(previous.candles[productId].at(-1), candles[0])) ||
			!same(
				inputs.closedBatch[productId],
				previous ? candles.slice(1) : candles,
			)
		)
			throw Error("INVALID_CONNECTOR");
	}
	const result = await stepPaperAbcBook({
		previous,
		arm: "C",
		...inputs,
	});
	if (
		result === "INVALID" ||
		result.next.revision !== cursor + 1 ||
		result.next.closeAt !== batch.close
	)
		throw Error("INVALID_STEP");
	const { next: book, decisions, operations, omitted: omissions } = result;
	return { book, decisions, operations, omissions };
}
