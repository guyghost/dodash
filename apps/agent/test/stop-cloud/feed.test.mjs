import { createHash } from "node:crypto";
import { resolvePaperStopCloud, STOP_DELIVERY } from "@dodash/models";
import { expect, it, vi } from "vitest";
import { deliverStopBatch } from "./delivery.mjs";
import { observeFeedSlot, restoreFeed } from "./feed.mjs";
import { replayFeedPrefix, rpcSnapshot } from "./feed-prefix.mjs";

function setup() {
	const steps = Array.from({ length: 12 }, (_, i) => {
		const revision = i + 1,
			closeAt = STOP_DELIVERY.firstClose + i * 300000;
		return {
			book: { revision },
			publications:
				revision < 10
					? []
					: STOP_DELIVERY.products.map((productId) => ({
							type: "PUBLISH",
							productId,
							sessionId: `LOCAL-STOP-${productId}`,
							revision,
							closeAt,
							publishedAt: closeAt + 90000,
							position:
								revision === 12 && productId === "SOL-USD"
									? { side: "LONG", stop: 99, quantity: 2, enteredAt: closeAt }
									: null,
						})),
		};
	});
	const state = {
		status: "ready",
		revision: 12,
		confirmed: 4,
		head: steps.reduce(
			(h, s) =>
				createHash("sha256")
					.update(JSON.stringify([h, s]))
					.digest("hex"),
			null,
		),
	};
	const rows = [];
	const journal = {
		snapshot: () => structuredClone({ steps, state }),
		stop: () => {
			state.status = "halted";
		},
		fail: () => {
			state.status = "failed";
		},
	};
	const readings = {
		snapshot: () => structuredClone(rows),
		append: (head, seq, event) => rows.push({ head, seq, event }),
	};
	const streams = replayFeedPrefix(steps, []);
	const remote = new Map(
		streams.map((s) => [s.productId, rpcSnapshot(s.feed)]),
	);
	const transport = {
		snapshot: async (id) => structuredClone(remote.get(id)),
		append: vi.fn(async (id, seq, event) => {
			const prior = remote.get(id);
			expect(seq).toBe(prior.seq + 1);
			const after = { seq, state: resolvePaperStopCloud(prior.state, event) };
			remote.set(id, after);
			return after;
		}),
	};
	const feed = streams[2].feed;
	const io = {
		now: () => feed.cloud.relay.publishedAt,
		request: vi.fn(async () => new Response("unavailable", { status: 503 })),
	};
	const observe = () => observeFeedSlot(journal, readings, transport, feed, io);
	return {
		steps,
		state,
		readings,
		journal,
		transport,
		rows,
		remote,
		io,
		observe,
	};
}

it("V1: read only after durable reservation; 429 halts both journals", async () => {
	const { observe, rows, io, state } = setup();
	io.request.mockImplementation(
		async () =>
			new Response("limited", {
				status: rows[0]?.event.type === "RESERVE" ? 429 : 503,
			}),
	);
	expect((await observe()).status).toBe("halted");
	expect(state.status).toBe("halted");
	expect(rows.map((r) => r.event.type)).toEqual(["RESERVE", "RATE_LIMIT"]);
	expect(io.request).toHaveBeenCalledOnce();
});
it("V1: skipping a missed slot consumes no request", async () => {
	const { observe, io, rows } = setup();
	const now = io.now();
	io.now = () => now + 501;
	await observe();
	expect(io.request).not.toHaveBeenCalled();
	expect(rows.map((r) => r.event.type)).toEqual(["MISS"]);
});
it.each(["RESERVE", "UNAVAILABLE"])(
	"V2: lost %s receipt halts without retry",
	async (lost) => {
		const { observe, io, state, transport } = setup();
		const append = transport.append;
		transport.append = async (...args) => {
			const result = await append(...args);
			if (args[2].type === lost) throw Error("LOST");
			return result;
		};
		await expect(observe()).rejects.toThrow("LOST");
		expect(state.status).toBe("halted");
		await expect(observe()).rejects.toThrow("LOCAL_CONFLICT");
		expect(io.request).toHaveBeenCalledTimes(lost === "RESERVE" ? 0 : 1);
	},
);
it("V2: checkpoint, seq and reservation prefix must all match before delivery", async () => {
	const { steps, observe, rows, state, journal, readings, transport } = setup();
	await observe();
	expect(rows.map((r) => r.event.type)).toEqual(["RESERVE", "UNAVAILABLE"]);
	for (const prefix of [
		rows.slice(0, 1),
		rows.slice(1),
		[{ ...rows[0], head: "0".repeat(64) }, rows[1]],
		[rows[0], { ...rows[1], seq: 10 }],
	])
		expect(() => replayFeedPrefix(steps, prefix)).toThrow(
			"INVALID_FEED_PREFIX",
		);
	state.status = "pending";
	transport.append.mockClear();
	await expect(deliverStopBatch(journal, transport, readings)).rejects.toThrow(
		"INVALID_FEED_PREFIX",
	);
	expect(state.status).toBe("failed");
	expect(transport.append).not.toHaveBeenCalled();
});
it("V2: same RPC sequence with divergent counters is refused on recovery", async () => {
	const { observe, remote, journal, readings, transport, state } = setup();
	await observe();
	expect(
		(await restoreFeed(journal, readings, transport))[2].cloud.attempts,
	).toBe(1);
	const entry = remote.get("SOL-USD");
	entry.state = { ...entry.state, attempts: 0 };
	await expect(restoreFeed(journal, readings, transport)).rejects.toThrow(
		"REMOTE_DIVERGENCE",
	);
	expect(state.status).toBe("failed");
});
