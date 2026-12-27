// Host-only probes. Neither the oracle nor these inputs enter the build graph.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
	continuousBatch,
	autonomousPolicy as policy,
	STOP_DAY,
} from "@dodash/models";
import {
	autonomousBook,
	autonomousCandles,
} from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { autonomousBatch } from "../../scripts/paper-stop-autonomous-market.mjs";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { loadShadowEngine } from "../../scripts/paper-stop-shadow-book.mjs";
import { enduranceCandles } from "../abc-endurance/fixture.ts";
import { enduranceProof, hashCanonical } from "../abc-endurance/proof.ts";
import { createEngineClient } from "./engine.mjs";
import { check } from "./wire.mjs";

function probe(request) {
	return createEngineClient({
		request,
		destroy: async () => {},
		owner: "probe",
		run: "SIM-P2.1z2",
		generation: 1,
		manifestHash: digest(policy),
	});
}
function batch(index) {
	const current = enduranceCandles(index),
		previous = index && enduranceCandles(index - 1);
	return continuousBatch(
		policy.products.map((productId) => ({
			productId,
			candles: previous
				? [previous[productId].at(-1), ...current[productId]]
				: current[productId],
		})),
	);
}

// The frozen SWI digest combines A, B and C. Compute A/B outside the image;
// only the image's own C book, decisions, operations and omissions qualify.
export async function checkEngineParity(request) {
	const bytes = await readFile(
		new URL("../abc-endurance/oracle.json", import.meta.url),
	);
	check(
		createHash("sha256").update(bytes).digest("hex") === policy.oracleSha256,
	);
	const oracle = JSON.parse(bytes);
	check(oracle.version === "P1.7f-v1" && oracle.proofs.length === 144);
	const { enduranceIndicators, stepPaperAbcBook } = await loadShadowEngine();
	const engine = probe(request),
		books = { A: null, B: null };
	try {
		for (let cursor = 0; cursor < 3; cursor++) {
			const grid = batch(cursor);
			const [input, step] = await Promise.all([
				enduranceIndicators(grid, { control: { cursor }, books }),
				engine.candidate(grid),
			]);
			const results = {};
			for (const arm of ["A", "B"]) {
				const result = await stepPaperAbcBook({
					arm,
					previous: books[arm],
					...input,
				});
				check(result !== "INVALID");
				results[arm] = result;
				books[arm] = result.next;
			}
			const { decisions, operations, omissions: omitted } = step;
			const next = await engine.publish(step);
			check(digest(next) === digest(step.book));
			results.C = { next, decisions, operations, omitted };
			check(
				hashCanonical(enduranceProof({ ...input, results })) ===
					hashCanonical(oracle.proofs[cursor]),
			);
		}
		return { vectors: 3, oracleSha256: policy.oracleSha256 };
	} finally {
		await engine.close();
	}
}

function quote(book, productId, slotAt, hit = true) {
	const { protection, portfolio } = book.pockets[productId];
	const raw = autonomousBook(
		{
			productId,
			stop: protection.stopLossPrice,
			quantity: portfolio.positionQuantity,
		},
		slotAt,
		hit,
	);
	return {
		productId,
		slotAt,
		sentAt: slotAt + 5,
		receivedAt: slotAt + 20,
		raw,
	};
}

export async function checkEngineEconomy(request) {
	const engine = probe(request);
	try {
		const first = await engine.publish(await engine.candidate(batch(0)));
		const id = "SOL-USD";
		check(
			first.pockets[id].pending?.type === "LIMIT" &&
				first.pockets[id].portfolio.positionQuantity === 0 &&
				first.exposure[id] > 0,
		);
		const book = await engine.publish(await engine.candidate(batch(1)));
		const miss = await engine.book(
			quote(book, id, book.closeAt + 115000, false),
		);
		const state = {
			run: "SIM-P2.1z2",
			owner: "probe",
			hash: digest(policy),
			generation: 3,
			bookHash: digest(book),
			revision: 2,
		};
		check(
			!miss.fill && digest(miss.book) === digest(book) && engine.matches(state),
		);
		const hit = quote(book, id, book.closeAt + 120000);
		const { book: sold, fill } = await engine.book(hit);
		const price =
			hit.raw.levels[0].reduce((sum, bid) => sum + Number(bid.px), 0) / 2;
		const qty = book.pockets[id].portfolio.positionQuantity;
		check(
			qty > 0 &&
				fill.quantity === qty &&
				Math.abs(fill.price - price) < 1e-9 &&
				Math.abs(fill.fee - price * qty * 0.0006) < 1e-9 &&
				sold.exposure[id] === 0 &&
				digest(engine.parent()) === digest(sold) &&
				!engine.matches(state) &&
				engine.matches({ ...state, generation: 4, bookHash: digest(sold) }),
		);
		const after = await engine.publish(await engine.candidate(batch(2)));
		check(
			after.pockets[id].lastTradeAt === hit.receivedAt &&
				after.pockets[id].portfolio.positionQuantity === 0,
		);
		return { revisions: 3, sales: 1 };
	} finally {
		await engine.close();
	}
}

// Exercise the two distinct parents at midnight. The first sale is already
// late for C16; the second can be observed while C16 is still in the child.
export async function checkEngineMidnight(request) {
	const engine = probe(request),
		midnight = Date.UTC(2027, 2, 12);
	try {
		let raw = null,
			book;
		for (let i = 1; i <= 18; i++) {
			const next = autonomousCandles(STOP_DAY.startAt, i);
			const grid = autonomousBatch(STOP_DAY.startAt, i, next, raw);
			raw = next;
			const input = continuousBatch(
				grid.series.map(({ productId, candles }) => ({
					productId,
					candles: candles.map((c) => ({
						...c,
						start:
							c.start - STOP_DAY.startAt + midnight - 16 * policy.intervalMs,
					})),
				})),
			);
			if (i === 13)
				await engine.book(quote(book, "SOL-USD", book.closeAt + 120000));
			if (i !== 16) {
				book = await engine.publish(await engine.candidate(input));
				continue;
			}
			const eth = await engine.book(quote(book, "ETH-USD", midnight));
			for (const id of policy.products) {
				const window = eth.book.pockets[id].dailyRiskWindow;
				check(
					window.utcDayStart === midnight &&
						window.openingEquity === book.equity[id],
				);
			}
			const [step, xrp] = await Promise.all([
				engine.candidate(input),
				engine.book(quote(book, "XRP-USD", midnight + 65000)),
			]);
			check(digest(engine.parent()) === digest(book));
			book = await engine.publish(step);
			for (const { fill } of [eth, xrp]) {
				const p = book.pockets[fill.productId];
				check(
					p.lastTradeAt === fill.lastTradeAt &&
						p.fees === fill.fees &&
						p.protection === null &&
						Math.abs(
							p.lastDailyPnl - (fill.cash - p.dailyRiskWindow.openingEquity),
						) < 1e-9,
				);
			}
		}
		check(book.revision === 18);
		return { revisions: 18, sales: 3 };
	} finally {
		await engine.close();
	}
}
