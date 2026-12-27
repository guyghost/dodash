// Host-only. The archived C outputs must agree both with a fresh native child
// and, up to the interposed sale, with the frozen SWI A/B/C reference.
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual as same } from "node:util";
import { autonomousPolicy as policy } from "@dodash/models";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { loadShadowEngine } from "../../scripts/paper-stop-shadow-book.mjs";
import { enduranceProof, hashCanonical } from "../abc-endurance/proof.ts";
import {
	qualificationBatch,
	qualificationIdentity,
	qualificationQuote,
} from "./qualification-engine.mjs";
import { check, identity, reply, wireHead } from "./wire.mjs";

const sol = "SOL-USD";
async function oracle(steps) {
	const bytes = readFileSync(
		new URL("../abc-endurance/oracle.json", import.meta.url),
	);
	check(hash("sha256", bytes, "hex") === policy.oracleSha256);
	const reference = JSON.parse(bytes);
	check(reference.version === "P1.7f-v1" && reference.proofs.length === 144);
	const { enduranceIndicators, stepPaperAbcBook } = await loadShadowEngine();
	const books = { A: null, B: null };
	for (let cursor = 0; cursor < 2; cursor++) {
		const input = await enduranceIndicators(qualificationBatch(cursor + 1), {
			control: { cursor },
			books,
		});
		const results = {};
		for (const arm of ["A", "B"]) {
			const step = await stepPaperAbcBook({
				arm,
				previous: books[arm],
				...input,
			});
			check(step !== "INVALID");
			books[arm] = step.next;
			results[arm] = step;
		}
		const {
			book: next,
			decisions,
			operations,
			omissions: omitted,
		} = steps[cursor];
		results.C = { next, decisions, operations, omitted };
		check(
			hashCanonical(enduranceProof({ ...input, results })) ===
				hashCanonical(reference.proofs[cursor]),
		);
	}
}

// Price directly from the standing order and the actual depth consumed, not
// the server's reported VWAP, average cost or cash. Include both fee legs.
export function checkQualificationSettlement(
	[first, second, third],
	quote,
	{ fill, book },
) {
	const p1 = first.book.pockets[sol],
		p2 = second.book.pockets[sol];
	const order = p1.pending;
	const trades = second.decisions.find(
		(row) => row.productId === sol,
	).settlements;
	check(
		order?.type === "LIMIT" &&
			order.side === "BUY" &&
			p1.portfolio.positionQuantity === 0 &&
			trades.length === 1 &&
			trades[0].outcome === "FILLED" &&
			trades[0].clientOrderId === order.clientOrderId &&
			p2.pending === null &&
			p2.protection?.side === "LONG",
	);
	const { quantity: q, limitPrice: price } = order;
	const bids = quote.raw.levels[0];
	const firstSize = Number(bids[0].sz),
		remaining = q - firstSize;
	check(
		q > 0 &&
			price > 0 &&
			bids.length === 2 &&
			Number(bids[0].px) > Number(bids[1].px) &&
			Number(bids[0].px) <= p2.protection.stopLossPrice &&
			firstSize > 0 &&
			remaining > 0 &&
			remaining <= Number(bids[1].sz),
	);
	const gross = Number(bids[0].px) * firstSize + Number(bids[1].px) * remaining;
	const buyFee = (price * q) / 10000,
		sellFee = (gross * 6) / 10000;
	const cost = price * q + buyFee,
		net = gross - sellFee - cost;
	const initial = policy.initialUsdPerProduct,
		cash = initial + net;
	let absoluteErrorUsd = 0;
	function amount(actual, expected) {
		const error = Math.abs(actual - expected);
		check(Number.isFinite(actual) && error <= 1e-9);
		absoluteErrorUsd = Math.max(error, absoluteErrorUsd);
	}
	check(
		trades[0].quantity === q &&
			p2.portfolio.positionQuantity === q &&
			fill.productId === sol &&
			fill.side === "SELL" &&
			fill.quantity === q &&
			fill.lastTradeAt === quote.receivedAt,
	);
	amount(first.book.exposure[sol], price * q);
	amount(trades[0].price, price);
	amount(trades[0].fee, buyFee);
	amount(p2.fees, buyFee);
	amount(p2.portfolio.averagePrice, cost / q);
	amount(p2.portfolio.cash, initial - cost);
	amount(fill.price, gross / q);
	amount(fill.fee, sellFee);
	amount(fill.fees, buyFee + sellFee);
	amount(fill.cash, cash);
	amount(fill.equity, cash);
	amount(fill.realizedPnl, net);
	amount(fill.lastDailyPnl, net);
	for (const next of [book, third.book]) {
		const pocket = next.pockets[sol];
		check(
			pocket.lastTradeAt === quote.receivedAt &&
				pocket.protection === null &&
				pocket.pending === null &&
				pocket.portfolio.positionQuantity === 0 &&
				policy.products.every((id) => next.exposure[id] === 0),
		);
		amount(pocket.portfolio.cash, cash);
		amount(next.equity[sol], cash);
		amount(pocket.fees, buyFee + sellFee);
		amount(pocket.realizedPnl, net);
		amount(pocket.lastDailyPnl, net);
	}
	return { bidLevels: bids.length, feeBps: 6, absoluteErrorUsd };
}

export async function auditQualificationEconomy(rows) {
	const requests = rows.filter((r) => r.event.type === "RESERVE"),
		responses = rows.filter((r) => r.event.type === "ACK");
	check(requests.length === 8 && responses.length === 8);
	const binding = qualificationIdentity(),
		head = wireHead(identity(binding), binding.generation);
	const native = createAutonomousEngine();
	const steps = [];
	let cursor = 0;
	function compare(kind, input, result) {
		const frame = head.reserve(kind, input);
		const envelope = reply(
			frame,
			kind === "BOOK" && result.fill === null
				? { unchanged: frame.parentHash }
				: result,
		);
		check(
			JSON.stringify(requests[cursor].payload) === JSON.stringify(frame) &&
				JSON.stringify(responses[cursor].payload) === JSON.stringify(envelope),
		);
		head.accept(frame, result);
		return responses[cursor++].payload.result;
	}
	async function revision(n) {
		const batch = qualificationBatch(n),
			step = await native.candidate(batch);
		const archived = compare("CANDIDATE", batch, step);
		const published = compare(
			"PUBLISH",
			digest(step),
			await native.publish(step),
		);
		check(same(archived.book, published));
		steps.push(archived);
		return published;
	}
	try {
		await revision(1);
		const parent = await revision(2);
		const miss = qualificationQuote(parent, false),
			hit = qualificationQuote(parent, true);
		const unchanged = await native.book(miss);
		check(unchanged.fill === null && same(unchanged.book, parent));
		compare("BOOK", miss, unchanged);
		const sale = compare("BOOK", hit, await native.book(hit));
		const final = await revision(3);
		check(cursor === 8 && same(native.parent(), final));
		const settlement = checkQualificationSettlement(steps, hit, sale);
		await oracle(steps);
		return {
			...settlement,
			oracleVectors: 2,
			posts: cursor,
			revisions: steps.length,
			bookHash: digest(final),
		};
	} finally {
		await native.close();
	}
}
