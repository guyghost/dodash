import { isDeepStrictEqual as same } from "node:util";
import { resolvePaperStopMarket } from "@dodash/models";
import { digest, requireProof } from "./paper-stop-autonomous-proof.mjs";

export async function settleAutonomousQuote(
	ctx,
	control,
	send,
	attempt,
	quote,
) {
	const { engine, accounts } = ctx;
	const { productId, slotAt, sentAt, receivedAt, raw } = quote;
	const position = control().positions[productId];
	const market = resolvePaperStopMarket({
		slotAt,
		sentAt,
		receivedAt,
		raw,
		coin: productId.split("-")[0],
		quantity: position.quantity,
		previousBookAt: position.lastBookAt,
	});
	requireProof(market.ok, "INVALID_SOURCE");
	const bid = market.book.bids[0].price;
	const event = {
		type: "BOOK",
		...attempt,
		sentAt,
		receivedAt,
		bookAt: market.bookAt,
		bid,
		fillHash: null,
	};
	if (bid <= position.stop && market.sellVwap === null)
		return { event, payload: { raw, fill: null } };
	const { book, fill } = await engine.book(quote);
	if (!fill) {
		requireProof(
			bid > position.stop && same(book, ctx.book),
			"INVALID_SETTLEMENT",
		);
		await send(event, { raw, fill: null });
	} else {
		const payload = { raw, fill, book };
		accounts.sale(payload, event);
		await send(
			{ ...event, bookHash: digest(book), fillHash: digest(fill) },
			payload,
		);
		ctx.book = book;
	}
	return null;
}
