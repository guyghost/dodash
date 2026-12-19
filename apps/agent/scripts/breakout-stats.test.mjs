import { expect, test } from "vitest";
import { stats } from "./breakout-stats.mjs";

const intervalMs = 300000;
function fixture(series) {
	const products = Object.keys(series);
	const candles = Object.fromEntries(
		products.map((id) => [
			id,
			[100, ...series[id]].map((close, i) => ({
				start: i * intervalMs,
				close,
			})),
		]),
	);
	const input = {
		warmup: 1,
		initialCapital: 200,
		intervalMs,
		candles,
		broker: { feeBps: 0, slippageBps: 0 },
	};
	const rows = series[products[0]].flatMap((_, i) =>
		products.map((productId) => ({
			productId,
			closeAt: (i + 2) * intervalMs,
			positionQuantity: 0,
			averagePrice: 0,
			realizedPnl: 0,
			equity: 200,
			dueAt: null,
			reservation: 0,
			settlements: [],
		})),
	);
	return { input, rows, products };
}

const fill = (price) => [
	{ outcome: "FILLED", price, quantity: 1, fee: 1, parentClose: 300000 },
];

test("V3 — flat, zero net close and no losses: P1.1 keeps its exact JSON schema", () => {
	const { input, rows, products } = fixture({ X: [100, 102] });
	Object.assign(rows[0], {
		positionQuantity: 1,
		averagePrice: 101,
		equity: 199,
		settlements: fill(100),
	});
	rows[1].settlements = fill(102);
	const descriptive = stats(input, rows, products);
	const prospective = stats(input, rows, products, true);
	expect(prospective).toMatchObject({
		open: 0,
		reservation: 0,
		limits: { pending: 0 },
		closed: 1,
		fees: 2,
		pnl: 0,
		realized: 0,
		unrealized: 0,
		winRate: 0,
		expectancy: 0,
		profitFactor: null,
		sharpe: { ok: true, sharpe: expect.any(Number) },
	});
	delete prospective.open;
	delete prospective.reservation;
	delete prospective.limits.pending;
	expect(JSON.stringify(descriptive)).toBe(JSON.stringify(prospective));
});

test("V3 — long and short use fee-adjusted bases and consolidated marked drawdown", () => {
	const { input, rows, products } = fixture({ X: [110, 105], Y: [95, 110] });
	for (const [i, row] of rows.entries()) {
		const positionQuantity = row.productId === "X" ? 1 : -1;
		Object.assign(row, {
			positionQuantity,
			averagePrice: 100 + positionQuantity,
			equity: [209, 204, 204, 189][i],
			settlements: i < 2 ? fill(100) : [],
		});
	}
	const portfolio = stats(input, rows, products, true);
	expect(portfolio).toMatchObject({
		open: 2,
		closed: 0,
		fees: 2,
		pnl: -7,
		realized: 0,
		unrealized: -7,
		expectancy: null,
		winRate: null,
		profitFactor: null,
	});
	expect(portfolio.maxDrawdown).toBeCloseTo(1 - 393 / 413, 12);
	expect(() => stats(input, rows, products)).toThrow("OPEN_POSITION");
	rows[3].equity--;
	expect(() => stats(input, rows, products, true)).toThrow("PNL_MISMATCH");
});

test("V3 — entry settled before an immediate exit counts both fees and one round trip", () => {
	const { input, rows, products } = fixture({ X: [103] });
	Object.assign(rows[0], {
		equity: 201,
		realizedPnl: 1,
		settlements: [...fill(100), { ...fill(103)[0], parentClose: 600000 }],
	});
	expect(stats(input, rows, products, true)).toMatchObject({
		open: 0,
		closed: 1,
		pnl: 1,
		fees: 2,
		limits: { filled: 1 },
	});
	rows[0].settlements[1].quantity = 2;
	expect(() => stats(input, rows, products, true)).toThrow(
		"UNSUPPORTED_SETTLEMENT",
	);
});

test("V3 — pending limits, including a zero reservation, are not settled or charged", () => {
	const { input, rows, products } = fixture({ X: [100], Y: [100] });
	for (const row of rows) row.dueAt = row.closeAt + intervalMs;
	rows[0].reservation = 75;
	expect(stats(input, rows, products, true)).toMatchObject({
		reservation: 75,
		limits: { pending: 2, filled: 0, expired: 0, cancelled: 0, fillRate: null },
		fees: 0,
		pnl: 0,
		closed: 0,
		sharpe: { ok: false },
	});
	expect(() => stats(input, rows, products)).toThrow("UNSUPPORTED_SETTLEMENT");
});

test("V3 — a latent loss does not affect net closed PF, win rate or expectancy", () => {
	const { input, rows, products } = fixture({ X: [100, 106, 100, 90] });
	Object.assign(rows[0], {
		positionQuantity: 1,
		averagePrice: 101,
		equity: 199,
		settlements: fill(100),
	});
	Object.assign(rows[1], {
		realizedPnl: 4,
		equity: 204,
		settlements: fill(106),
	});
	Object.assign(rows[2], {
		positionQuantity: 1,
		averagePrice: 101,
		realizedPnl: 4,
		equity: 203,
		settlements: fill(100),
	});
	Object.assign(rows[3], {
		positionQuantity: 1,
		averagePrice: 101,
		realizedPnl: 4,
		equity: 193,
	});
	expect(stats(input, rows, products, true)).toMatchObject({
		open: 1,
		closed: 1,
		fees: 3,
		pnl: -7,
		realized: 4,
		unrealized: -11,
		profitFactor: null,
		winRate: 1,
		expectancy: 4,
	});
});
