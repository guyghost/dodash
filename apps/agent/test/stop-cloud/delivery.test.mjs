import { createHash } from "node:crypto";
import {
	initialPaperStopCloud,
	resolvePaperStopCloud,
	STOP_DELIVERY,
} from "@dodash/models";
import { expect, it, vi } from "vitest";
import { deliverStopBatch } from "./delivery.mjs";

function setup() {
	const { products, firstClose, intervalMs } = STOP_DELIVERY;
	const closeAt = firstClose + 9 * intervalMs;
	const publications = products.map((productId) => ({
		type: "PUBLISH",
		productId,
		sessionId: `LOCAL-STOP-${productId}`,
		closeAt,
		publishedAt: closeAt + 90000,
		revision: 10,
		position: null,
	}));
	const remote = new Map(
		publications.map((p) => [
			p.productId,
			{ seq: 0, state: initialPaperStopCloud(p.sessionId, p.productId) },
		]),
	);
	let state = { revision: 10, confirmed: 0, status: "pending" };
	const journal = {
		snapshot: () =>
			structuredClone({
				state,
				steps: [{ book: { revision: 10 }, publications }],
			}),
		fail: () => {
			state.status = "failed";
		},
		stop: () => {
			state.status = "halted";
		},
		ack: vi.fn((e) => {
			const p = publications[state.confirmed];
			expect(e).toEqual({
				type: "ACK",
				revision: 10,
				productId: p.productId,
				seq: 1,
				digest: createHash("sha256").update(JSON.stringify(p)).digest("hex"),
			});
			state = {
				...state,
				confirmed: state.confirmed + 1,
				status: state.confirmed === 3 ? "ready" : "pending",
			};
			return structuredClone(state);
		}),
	};
	const transport = {
		snapshot: vi.fn(async (id) => structuredClone(remote.get(id))),
		append: vi.fn(async (id, seq, p) => {
			const entry = remote.get(id);
			expect(seq).toBe(entry.seq + 1);
			expect(p).toEqual(publications.find((x) => x.productId === id));
			const after = { seq, state: resolvePaperStopCloud(entry.state, p) };
			remote.set(id, after);
			return structuredClone(after);
		}),
	};
	return { journal, transport, remote, products };
}
it("V3: a lost response leaves a partial outbox; only explicit reconciliation delivers the suffix", async () => {
	const { journal, transport, products } = setup();
	const append = transport.append;
	await expect(
		deliverStopBatch(journal, {
			...transport,
			append: async (...a) => {
				const receipt = await append(...a);
				if (a[0] === products[1]) throw Error("LOST");
				return receipt;
			},
		}),
	).rejects.toThrow("LOST");
	expect(journal.snapshot().state.confirmed).toBe(1);
	expect(append).toHaveBeenCalledTimes(2);
	expect(await deliverStopBatch(journal, transport)).toEqual({
		revision: 10,
		reconciled: 1,
		appended: 2,
	});
	expect(append.mock.calls.map((a) => a[0])).toEqual(products);
	await expect(deliverStopBatch(journal, transport)).rejects.toThrow(
		"NOT_PENDING",
	);
});
it("V3: a divergent last product blocks the entire suffix before writes", async () => {
	const { journal, transport, remote, products } = setup();
	const entry = remote.get(products[3]);
	entry.state = { ...entry.state, status: "halted" };
	await expect(deliverStopBatch(journal, transport)).rejects.toThrow(
		"REMOTE_DIVERGENCE",
	);
	expect(journal.snapshot().state.status).toBe("failed");
	expect(transport.append).not.toHaveBeenCalled();
});
it("V3: a receipt with the correct sequence but wrong state cannot acknowledge", async () => {
	const { journal, transport } = setup();
	await expect(
		deliverStopBatch(journal, {
			...transport,
			append: async (...a) => {
				const result = await transport.append(...a);
				result.state.relay.revision++;
				return result;
			},
		}),
	).rejects.toThrow("REMOTE_DIVERGENCE");
	expect(journal.ack).not.toHaveBeenCalled();
});
it("V3: STOP while awaiting a snapshot or a write vetoes any further confirmation", async () => {
	for (const field of ["snapshot", "append"]) {
		const { journal, transport } = setup();
		await expect(
			deliverStopBatch(journal, {
				...transport,
				[field]: async (...args) => {
					const result = await transport[field](...args);
					journal.stop();
					return result;
				},
			}),
		).rejects.toThrow("LOCAL_CONFLICT");
		expect(journal.ack).not.toHaveBeenCalled();
		expect(transport.append).toHaveBeenCalledTimes(field === "append" ? 1 : 0);
		expect(journal.snapshot().state.status).toBe("halted");
	}
});
