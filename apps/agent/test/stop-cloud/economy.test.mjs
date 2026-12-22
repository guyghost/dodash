import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { STOP_DELIVERY } from "@dodash/models";
import { expect, it } from "vitest";
import {
	computeDeliveryStep,
	deliveryBatches,
	validateDeliveryStep,
} from "./economy.mjs";

it("rejects a revised synthetic grid and out-of-order bootstrap before computation", async () => {
	const batches = deliveryBatches();
	expect(batches).toHaveLength(13);
	for (const [i, batch] of batches.entries()) {
		expect(batch.close).toBe(
			STOP_DELIVERY.firstClose + i * STOP_DELIVERY.intervalMs,
		);
		for (const series of batch.series)
			expect(series.candles).toHaveLength(i ? 2 : 201);
	}
	batches[0].series[0].candles[0].volume++;
	for (const batch of batches.slice(0, 2))
		await expect(computeDeliveryStep(null, batch)).rejects.toThrow(
			"INVALID_STEP",
		);
});

it("restores every real C book via SQLite, preserving one passive fill, protection and reversal", async () => {
	const db = new DatabaseSync(":memory:");
	try {
		db.exec(
			"CREATE TABLE steps (revision INTEGER PRIMARY KEY, payload TEXT NOT NULL) STRICT",
		);
		const write = db.prepare("INSERT INTO steps VALUES (?,?)");
		const read = db.prepare("SELECT payload FROM steps WHERE revision=?");
		const steps = [];
		for (const [i, batch] of deliveryBatches().entries()) {
			const step = await computeDeliveryStep(steps.at(-1)?.book ?? null, batch);
			write.run(i + 1, JSON.stringify(step));
			const restored = JSON.parse(read.get(i + 1).payload);
			assert.deepStrictEqual(restored, step);
			// Returned candles must not alias the fixture used for later validation.
			step.book.candles["BTC-USD"].at(-1).volume++;
			expect(() => validateDeliveryStep(step)).toThrow("INVALID_STEP");
			expect(validateDeliveryStep(restored)).toBe(restored);
			steps.push(restored);
			expect(restored.publications.map((p) => p.productId)).toEqual(
				i < 9 ? [] : STOP_DELIVERY.products,
			);
		}
		const [pending, filled, closed] = steps.slice(10);
		const sol = "SOL-USD";
		const intent = pending.book.pockets[sol].pending;
		expect(pending.omissions.map((o) => o.productId)).toEqual([
			"ETH-USD",
			"XRP-USD",
		]);
		expect(
			steps
				.flatMap((s) => s.operations)
				.filter((o) => o.id === `settle:${intent.clientOrderId}`),
		).toHaveLength(1);
		expect(filled.operations[0].settlement.outcome).toBe("FILLED");
		expect(filled.book.pockets[sol].pending).toBeNull();
		const events = steps.flatMap((s) => s.publications);
		expect(events).toHaveLength(16);
		expect(events.filter((p) => p.position !== null)).toEqual([
			{
				type: "PUBLISH",
				sessionId: `LOCAL-STOP-${sol}`,
				productId: sol,
				revision: 12,
				closeAt: filled.book.closeAt,
				publishedAt: filled.book.closeAt + 90000,
				position: {
					side: "LONG",
					quantity: intent.quantity,
					enteredAt: filled.book.closeAt,
					stop: filled.book.pockets[sol].protection.stopLossPrice,
				},
			},
		]);
		expect(closed.book.pockets[sol].portfolio.positionQuantity).toBe(0);
		for (const change of [
			(s) => (s.book.configHash = "foreign"),
			(s) => s.book.closeAt++,
			(s) => s.book.pockets[sol].revision--,
			(s) => s.book.candles[sol][0].start++,
			(s) => s.book.exposure[sol]++,
			(s) => s.book.pockets[sol].portfolio.cash++,
			(s) => s.book.pockets[sol].protection.stopLossPrice++,
			(s) => s.decisions[2].lastTradeAt++,
			(s) => s.decisions.reverse(),
			(s) => s.operations.pop(),
			(s) => s.publications.reverse(),
			(s) => s.publications[2].position.stop++,
			(s) => (s.publications[2].sessionId = "foreign"),
		]) {
			const bad = structuredClone(filled);
			change(bad);
			expect(() => validateDeliveryStep(bad)).toThrow("INVALID_STEP");
		}
		pending.book.pockets[sol].pending = null;
		expect(() => validateDeliveryStep(pending)).toThrow("INVALID_STEP");
		await expect(
			computeDeliveryStep(pending.book, deliveryBatches()[11]),
		).rejects.toThrow("INVALID_STEP");
		await expect(
			computeDeliveryStep(closed.book, deliveryBatches()[12]),
		).rejects.toThrow("INVALID_STEP");
	} finally {
		db.close();
	}
}, 120000);
