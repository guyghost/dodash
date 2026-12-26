import {
	ABC_PROTOCOL,
	type ContinuousBatch,
	continuousBatch,
} from "@dodash/models";
import { expect, it } from "vitest";
import {
	products,
	syntheticCandles,
} from "../../../apps/agent/test/abc-lab/indicators-fixture.js";
import {
	createAutonomousAbcSession,
	type PaperAbcBook,
	stepPaperAbcBook,
} from "../scripts/abc-book.js";

const sol = "SOL-USD";
const { intervalMs } = ABC_PROTOCOL;
function batch(index: number) {
	const entry = syntheticCandles(0),
		fill = syntheticCandles(1);
	return continuousBatch(
		products.map((productId) => {
			const first = entry[productId]!,
				last = fill[productId]![0]!;
			const flat = (n: number) => ({
				...last,
				start: last.start + n * intervalMs,
				open: last.close,
				high: last.close,
				low: last.close,
			});
			return {
				productId,
				candles:
					index === 0
						? first
						: index === 1
							? [first.at(-1)!, last]
							: [index === 2 ? last : flat(index - 2), flat(index - 1)],
			};
		}),
	);
}
function quote(book: PaperAbcBook, slotAt: number) {
	const stop = Math.floor(book.pockets[sol]!.protection!.stopLossPrice);
	const level = (p: number) => ({ px: String(p), sz: "100", n: 1 });
	return {
		productId: sol,
		slotAt,
		sentAt: slotAt + 5,
		receivedAt: slotAt + 50,
		raw: {
			coin: "SOL",
			time: slotAt + 30,
			levels: [[level(stop), level(stop - 1)], [level(stop + 1)]],
		},
	};
}
function ordinary(
	previous: PaperAbcBook,
	b: ContinuousBatch,
	native: PaperAbcBook,
) {
	return stepPaperAbcBook({
		previous,
		arm: "C",
		closedBatch: Object.fromEntries(
			b.series.map(({ productId, candles }) => [productId, candles.slice(1)]),
		),
		indicators: Object.fromEntries(
			products.map((id) => [id, [native.pockets[id]!.previousIndicators]]),
		),
	});
}
it.each([false, true])(
	"P2.1z: only a native sale unlocks its first eligible close (late=%s)",
	async (late) => {
		const session = createAutonomousAbcSession();
		const first = session.candidate(batch(0));
		await expect(session.candidate(batch(0))).rejects.toThrow("INVALID_STEP");
		const entry = await first;
		expect(entry.book.pockets[sol]!.pending).not.toBeNull();
		expect(() => session.publish({ ...entry, operations: [] })).toThrow(
			"INVALID_STEP",
		);
		session.publish(entry);
		expect(() => session.publish(entry)).toThrow("INVALID_STEP");
		const parent = session.publish(await session.candidate(batch(1)));
		const due = parent.closeAt + intervalMs;
		const before = quote(parent, due - 5000),
			after = quote(parent, due + 65000);
		expect(() => session.book(after)).toThrow("INVALID_STEP");
		if (late) {
			const step = await session.candidate(batch(2));
			expect(() => session.book(before)).toThrow("INVALID_STEP");
			const sale = session.book(after);
			expect(sale.fill?.lastTradeAt).toBe(after.receivedAt);
			expect(
				step.book.pockets[sol]!.portfolio.positionQuantity,
			).toBeGreaterThan(0);
			const projected = session.publish(step);
			expect(projected.pockets[sol]!.lastTradeAt).toBe(after.receivedAt);
			await advance(projected, 3);
		} else {
			const sale = session.book(before);
			expect(sale.fill?.lastTradeAt).toBe(before.receivedAt);
			await advance(sale.book, 2);
		}
		async function advance(sold: PaperAbcBook, i: number) {
			const next = await session.candidate(batch(i));
			expect(await ordinary(sold, batch(i), next.book)).toBe("INVALID");
			expect(next.book.pockets[sol]!.portfolio.positionQuantity).toBe(0);
			const published = session.publish(next);
			const normal = await session.candidate(batch(i + 1));
			expect(
				await ordinary(published, batch(i + 1), normal.book),
			).toMatchObject({ next: normal.book });
			session.publish(normal);
		}
	},
	60000,
);

it("P2.1z: rejects non-bootstrap input and a revised connector despite a fresh fingerprint", async () => {
	await expect(
		createAutonomousAbcSession().candidate(batch(1)),
	).rejects.toThrow("INVALID_SOURCE");
	const s = createAutonomousAbcSession();
	const prior = s.publish(await s.candidate(batch(0)));
	const revised = continuousBatch(
		batch(1).series.map(({ productId, candles }) => ({
			productId,
			candles: [{ ...candles[0]!, volume: 99 }, candles[1]!],
		})),
	);
	await expect(s.candidate(revised)).rejects.toThrow("INVALID_SOURCE");
	await expect(
		createAutonomousAbcSession().candidate({
			...batch(0),
			previous: prior,
		} as ContinuousBatch),
	).rejects.toThrow("INVALID_SOURCE");
}, 60000);
