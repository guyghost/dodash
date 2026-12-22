import { isDeepStrictEqual as same } from "node:util";
import { nextPaperStopFeedSlot, resolvePaperStopFeed } from "@dodash/models";
import { readStopSnapshot } from "../../scripts/paper-stop-market.mjs";
import { replayFeedPrefix, rpcSnapshot } from "./feed-prefix.mjs";

// One local producer. An uncertain read never gets a second network attempt.
export async function restoreFeed(journal, readings, transport) {
	const { state, steps } = journal.snapshot();
	if (!["ready", "ended"].includes(state.status) || state.confirmed !== 4)
		throw Error("NOT_DELIVERED");
	try {
		const streams = replayFeedPrefix(steps, readings.snapshot());
		for (const stream of streams) {
			const actual = await transport.snapshot(stream.productId);
			if (!same(actual, rpcSnapshot(stream.feed)))
				throw Error("REMOTE_DIVERGENCE");
		}
		if (!same(state, journal.snapshot().state)) throw Error("LOCAL_CONFLICT");
		return streams.map(({ feed }) => feed);
	} catch (error) {
		if (state.status === "ready") journal.fail();
		throw error;
	}
}

export async function observeFeedSlot(journal, readings, transport, feed, io) {
	const { productId, cloud } = feed;
	const slotAt = nextPaperStopFeedSlot(feed);
	if (slotAt === null) throw Error("NO_SLOT");
	const {
		sessionId,
		relay: { revision },
	} = cloud;
	const identity = { sessionId, productId },
		slot = { ...identity, slotAt, revision };
	const { state } = journal.snapshot();
	function current() {
		if (
			state.status !== "ready" ||
			state.confirmed !== 4 ||
			state.revision !== revision ||
			!same(state, journal.snapshot().state)
		)
			throw Error("LOCAL_CONFLICT");
	}
	async function append(event) {
		current();
		const next = resolvePaperStopFeed(feed, event);
		if (next.status === "failed" || next.seq !== feed.seq + 1)
			throw Error("INVALID_FEED_EVENT");
		const receipt = await transport.append(productId, next.seq, event);
		if (!same(receipt, rpcSnapshot(next))) throw Error("REMOTE_DIVERGENCE");
		readings.append(state.head, next.seq, event);
		feed = next;
		current();
	}
	try {
		current();
		if (!same(await transport.snapshot(productId), rpcSnapshot(feed)))
			throw Error("REMOTE_DIVERGENCE");
		const start = io.now();
		if (start < slotAt) throw Error("EARLY_SLOT");
		if (start > slotAt + 500) {
			await append({ ...slot, type: "MISS" });
			return feed;
		}
		await append({ ...slot, type: "RESERVE" });
		if (feed.status !== "pending") throw Error("NOT_RESERVED");
		const frame = await readStopSnapshot(productId.slice(0, -4), slotAt, io);
		if (frame.code === "RATE_LIMIT") {
			await append({ ...identity, type: "RATE_LIMIT", now: frame.receivedAt });
			journal.stop();
		} else if (frame.raw) {
			const { sentAt, receivedAt, raw } = frame;
			await append({ ...slot, type: "BOOK", sentAt, receivedAt, raw });
		} else await append({ ...slot, type: "UNAVAILABLE" });
		return feed;
	} catch (error) {
		journal.stop();
		throw error;
	}
}
