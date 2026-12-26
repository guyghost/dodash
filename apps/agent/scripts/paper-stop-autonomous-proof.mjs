import { createHash } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import {
	ABC_PROTOCOL,
	normalizePaperPositionProtection,
	STOP_DAY,
} from "@dodash/models";

export const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const emptyBook = "0".repeat(64);
export const { products } = ABC_PROTOCOL;
export const dayMs = 86400000;
export function requireProof(ok, code = "MISMATCH") {
	if (!ok) throw Error(code);
}

// A deterministic fixture cannot be reused as a real manifest or an ARM command.
export function simulationPlan(mode) {
	requireProof(["DAY", "CONTINUOUS"].includes(mode), "INVALID_CONFIG");
	const startAt = mode === "DAY" ? STOP_DAY.startAt : Date.UTC(2027, 2, 11);
	return {
		version: "P2.1z-v1",
		mode,
		run: `SIM-PAPER-C-${mode}-v1`,
		startAt,
		arm: "C",
		strategy: ABC_PROTOCOL.arms.C.configHash,
		profile: STOP_DAY.numericProfile,
		source: "SYNTHETIC",
		intervalMs: STOP_DAY.intervalMs,
		delayMs: STOP_DAY.wakeDelayMs,
		products,
		watchMs: 240000,
		deliveryMs: 12000,
	};
}
export function projectPositions(book) {
	requireProof(
		book.arm === "C" && book.configHash === ABC_PROTOCOL.arms.C.configHash,
		"INVALID_STEP",
	);
	return Object.fromEntries(
		products.map((id) => {
			const p = book.pockets[id];
			const { positionQuantity: quantity, averagePrice } = p.portfolio;
			if (quantity === 0) {
				requireProof(
					p.protection === null && p.enteredAt === null,
					"UNSUPPORTED_BOOK",
				);
				return [id, null];
			}
			const protection = normalizePaperPositionProtection(p.protection);
			requireProof(
				quantity > 0 &&
					Number.isFinite(quantity) &&
					protection?.side === "LONG" &&
					protection.averagePrice === averagePrice &&
					Number.isSafeInteger(p.enteredAt) &&
					protection.enteredAt === p.enteredAt,
				"UNSUPPORTED_BOOK",
			);
			return [
				id,
				{
					side: "LONG",
					enteredAt: p.enteredAt,
					quantity,
					stop: protection.stopLossPrice,
				},
			];
		}),
	);
}

// Rebuild cash and fees from actual fills, not from intended orders or a
// candidate rejected by a simultaneous stop. The marked value is not cash.
const amount = (a, b) =>
	requireProof(
		Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-9,
		"INVALID_SETTLEMENT",
	);
export function createAccounts() {
	const accounts = Object.fromEntries(
		products.map((id) => [
			id,
			{ cash: ABC_PROTOCOL.initialUsdPerProduct, quantity: 0, fees: 0 },
		]),
	);
	let entries = 0,
		ordinaryExits = 0,
		stops = 0,
		maxOpen = 0,
		intents = 0;
	function trade(id, fill, stop) {
		const p = accounts[id],
			{ quantity, price, fee } = fill;
		requireProof(
			quantity > 0 &&
				price > 0 &&
				fee >= 0 &&
				[quantity, price, fee].every(Number.isFinite),
			"INVALID_SETTLEMENT",
		);
		if (p.quantity === 0) {
			requireProof(
				!stop && fill.protection?.side === "LONG",
				"INVALID_SETTLEMENT",
			);
			p.quantity = quantity;
			p.cash -= quantity * price + fee;
			entries++;
		} else {
			amount(p.quantity, quantity);
			if (stop) {
				amount(fee, price * quantity * 0.0006);
				stops++;
			} else ordinaryExits++;
			p.cash += quantity * price - fee;
			p.quantity = 0;
		}
		p.fees += fee;
	}
	function check(book) {
		let open = 0;
		for (const id of products) {
			const p = accounts[id],
				{ portfolio, fees } = book.pockets[id];
			amount(p.cash, portfolio.cash);
			amount(p.quantity, portfolio.positionQuantity);
			amount(p.fees, fees);
			if (p.quantity > 0) open++;
		}
		maxOpen = Math.max(maxOpen, open);
	}
	return {
		sale({ raw, fill, book }, event) {
			// Reprice full size from each bid, independently of the paper broker.
			const { productId: id } = event;
			let remaining = accounts[id].quantity,
				total = 0;
			requireProof(
				remaining > 0 &&
					fill.productId === id &&
					fill.side === "SELL" &&
					fill.lastTradeAt === event.receivedAt,
				"INVALID_SETTLEMENT",
			);
			for (const bid of raw.levels[0]) {
				const used = Math.min(remaining, Number(bid.sz));
				total += used * Number(bid.px);
				remaining -= used;
				if (!remaining) break;
			}
			amount(remaining, 0);
			amount(total / accounts[id].quantity, fill.price);
			trade(id, fill, true);
			check(book);
		},
		publication(step, book, merged) {
			if (!merged) {
				requireProof(same(step.book, book));
				for (const row of step.decisions) {
					for (const fill of row.settlements)
						if (fill.outcome === "FILLED") trade(row.productId, fill, false);
					if (row.dueAt !== null) intents++;
				}
			}
			check(book);
		},
		summary(book) {
			check(book);
			const sum = (fn) => products.reduce((v, id) => v + fn(id), 0);
			const initial = ABC_PROTOCOL.initialUsdPerProduct * products.length;
			const cash = sum((id) => accounts[id].cash),
				fees = sum((id) => accounts[id].fees),
				equity = sum((id) => book.equity[id]);
			const open = products.filter((id) => accounts[id].quantity > 0);
			if (!open.length) amount(cash, equity);
			return {
				initial,
				cash,
				equity,
				fees,
				markedNet: equity - initial,
				entries,
				ordinaryExits,
				stops,
				intents,
				maxOpen,
				open,
				pending: products.filter((id) => book.pockets[id].pending !== null),
			};
		},
	};
}
