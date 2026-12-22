import { createHash } from "node:crypto";
import {
	initialPaperStopFeed,
	resolvePaperStopFeed,
	STOP_DELIVERY,
} from "@dodash/models";

export const rpcSnapshot = ({ seq, cloud }) => ({ seq, state: cloud });
function check(ok) {
	if (!ok) throw Error("INVALID_FEED_PREFIX");
}
// Authoritative publications come only from the economic journal. Every other
// event must be linked to that exact economic checkpoint and its physical RPC seq.
export function replayFeedPrefix(steps, rows, delivering = false) {
	const streams = STOP_DELIVERY.products.map((productId) => ({
		productId,
		feed: resolvePaperStopFeed(initialPaperStopFeed(productId), {
			type: "START",
		}),
	}));
	let head = null,
		cursor = 0;
	for (const [i, step] of steps.entries()) {
		const revision = i + 1;
		check(step.book.revision === revision);
		head = createHash("sha256")
			.update(JSON.stringify([head, step]))
			.digest("hex");
		if (revision < STOP_DELIVERY.firstDelivery) {
			check(!step.publications.length);
			continue;
		}
		for (const [index, s] of streams.entries()) {
			check(s.feed.status === "ready");
			s.before = rpcSnapshot(s.feed);
			s.publication = step.publications[index];
			s.feed = resolvePaperStopFeed(s.feed, s.publication);
			check(s.feed.status === "ready");
			s.after = rpcSnapshot(s.feed);
		}
		while (cursor < rows.length && rows[cursor].head === head) {
			check(!delivering || revision < steps.length);
			const { event, seq } = rows[cursor++];
			const s = streams.find((item) => item.productId === event.productId);
			check(
				s &&
					seq === s.feed.seq + 1 &&
					event.revision === revision &&
					["BOOK", "RESERVE", "UNAVAILABLE", "MISS"].includes(event.type),
			);
			s.feed = resolvePaperStopFeed(s.feed, event);
			check(s.feed.seq === seq && ["ready", "pending"].includes(s.feed.status));
		}
	}
	check(
		cursor === rows.length &&
			streams.every((s) => s.feed.status === "ready" && s.publication),
	);
	return streams;
}
