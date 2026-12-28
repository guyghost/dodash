// Portable economic proof. Readers always recompute from raw market inputs on
// their own engine. No process, filesystem or producer dependency in workerd.
import { isDeepStrictEqual as same } from "node:util";
import { resolvePaperStopMarket } from "@dodash/models";
import { autonomousBatch } from "../../scripts/paper-stop-autonomous-market.mjs";
import {
	createAccounts,
	digest,
	emptyBook,
	products,
	projectPositions,
	requireProof,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { genesis } from "../../scripts/paper-stop-autonomous-store-proof.mjs";
export function replayEconomy(engine, trackHistory = true) {
	return {
		engine,
		head: genesis().root,
		seq: 0,
		book: null,
		accounts: createAccounts(),
		prior: null,
		raw: {},
		step: null,
		control: null,
		history: trackHistory ? [] : null,
	};
}
function verifySale(ctx, e, payload, result) {
	const pos = ctx.control.positions[e.productId];
	const market = resolvePaperStopMarket({
		coin: e.productId.split("-")[0],
		slotAt: e.slotAt,
		sentAt: e.sentAt,
		receivedAt: e.receivedAt,
		previousBookAt: pos.lastBookAt,
		raw: payload.raw,
		quantity: pos.quantity,
	});
	requireProof(
		market.ok &&
			market.bookAt === e.bookAt &&
			market.book.bids[0].price === e.bid,
	);
	requireProof(same(result.fill, payload.fill));
	if (result.fill) {
		requireProof(
			e.bid <= pos.stop &&
				digest(result.fill) === e.fillHash &&
				same(result.book, payload.book) &&
				digest(result.book) === e.bookHash,
		);
		ctx.accounts.sale(payload, e);
		ctx.book = result.book;
	} else
		requireProof(
			e.bid > pos.stop && e.fillHash === null && same(ctx.book, result.book),
		);
}
export async function replayAutonomousEconomy(
	ctx,
	{ seq, head, event: e, state: s, payload: p },
) {
	requireProof(
		seq === ctx.seq + 1 && digest([ctx.head, seq, e, s, p]) === head,
		"INVALID_JOURNAL",
	);
	if (e.type === "RESULT" || e.type === "BOOK") {
		const family = e.type === "RESULT" ? "CANDLE" : "L2";
		const attempt = ctx.control.inFlight.find(
			(a) => a.productId === e.productId && a.family === family,
		);
		requireProof(attempt, "INVALID_JOURNAL");
		ctx.history?.push({ ...attempt, sentAt: e.sentAt });
	}
	switch (e.type) {
		case "SIMULATE":
			requireProof(seq === 1 && s.simulated);
			break;
		case "RESERVE":
		case "RESERVE_L2":
			// Only confirmed attempts can be recovered. Rebuild rolling limits
			// from actual sends below, never from earlier reservation times.
			break;
		case "RESULT":
			ctx.raw[e.productId] = p.raw;
			break;
		case "GRID_VERIFIED": {
			const raw = products.map((id) => ctx.raw[id]);
			const batch = autonomousBatch(s.startAt, e.revision, raw, ctx.prior);
			requireProof(
				digest(batch) === e.hash &&
					s.token.parentHash ===
						(ctx.engine.parent() ? digest(ctx.engine.parent()) : emptyBook),
			);
			// Recompute from the reservation parent. Never feed an asserted CANDIDATE
			// back to the engine, even when its financial effects were rejected.
			ctx.step = await ctx.engine.candidate(batch);
			ctx.prior = raw;
			ctx.raw = {};
			break;
		}
		case "BOOK": {
			const { productId, receivedAt, sentAt, slotAt } = e;
			verifySale(
				ctx,
				e,
				p,
				await ctx.engine.book({
					productId,
					receivedAt,
					sentAt,
					slotAt,
					raw: p.raw,
				}),
			);
			break;
		}
		case "CANDIDATE":
			requireProof(same(ctx.step, p.step) && digest(ctx.step) === e.hash);
			break;
		case "PUBLISH": {
			const book = await ctx.engine.publish(ctx.step);
			requireProof(
				same(projectPositions(book), e.positions) &&
					digest(book) === e.hash &&
					same(book, p.book),
			);
			ctx.accounts.publication(ctx.step, book, e.merged);
			ctx.book = book;
			ctx.step = null;
			break;
		}
		case "FINISH":
			requireProof(
				!ctx.step &&
					!s.inFlight.length &&
					s.status === "verifying" &&
					same(ctx.accounts.summary(ctx.book), p.accounts),
			);
			break;
		case "RENEW":
			requireProof(
				p.root === ctx.head && p.bookHash === s.bookHash && p.seq === seq - 1,
			);
			break;
		case "RECOVER":
		case "WATCH":
			break;
		default:
			throw Error("INVALID_JOURNAL");
	}
	ctx.seq = seq;
	ctx.head = head;
	ctx.control = s;
	const bookHash = ctx.book ? digest(ctx.book) : emptyBook;
	requireProof(bookHash === s.bookHash);
	return {
		state: ctx,
		head,
		bookHash,
		published: e.type === "PUBLISH",
		complete: e.type === "FINISH",
	};
}
