import {
	initialPaperStopContinuity,
	nextPaperStopContinuitySlot,
	normalizePaperPositionProtection,
	resolveDayStopContinuity,
	STOP_DAY,
} from "@dodash/models";
import { syntheticStopFrame } from "./paper-stop-comparison.mjs";

const scenarios = ["SUSTAINED", "REBOUND", "CLEAR", "GAP", "THIN"];
const { products, startAt, endAt, intervalMs, count, publicationDelayMs } =
	STOP_DAY;
function apply(state, event) {
	const next = resolveDayStopContinuity(state, event);
	if (next.status === "failed") throw Error(next.code);
	return next;
}

// No settlement or forthcoming protection is available to this loop.
function observe({ relay, active }, until, counters) {
	for (;;) {
		const slotAt = nextPaperStopContinuitySlot(relay);
		if (slotAt === null || slotAt >= until) return relay;
		const { revision, productId, position, slow } = relay;
		const frame = syntheticStopFrame({
			...position,
			productId,
			slotAt,
			openedAt: active.openedAt,
			scenario: active.scenario,
		});
		// A synthetic GAP represents a sent request with no usable reply. A
		// departure at or after publication is a missed slot, not a request.
		if (!frame || frame.sentAt < until) {
			counters.reads++;
			if (slow.nextAt === slotAt) counters.shared++;
		}
		const identity = { revision, productId, slotAt };
		if (frame && frame.receivedAt < until)
			relay = apply(relay, { type: "BOOK", ...identity, ...frame });
		else {
			counters.missing++;
			relay = apply(relay, { type: "MISS", ...identity });
		}
	}
}

function positionOf(protection, quantity, enteredAt) {
	const p = normalizePaperPositionProtection(protection);
	if (
		!p ||
		p.enteredAt !== enteredAt ||
		!Number.isFinite(quantity) ||
		quantity <= 0
	)
		throw Error("INVALID_POSITION");
	return { side: p.side, quantity, enteredAt, stop: p.stopLossPrice };
}

function publish(relay, active, row, progress) {
	const { closeAt, productId, positionQuantity } = row;
	const publication = {
		type: "PUBLISH",
		revision: relay.revision + 1,
		productId,
		closeAt,
		publishedAt: closeAt + publicationDelayMs,
	};
	// Process fills in ledger order, including a passive entry and immediate
	// exit on the same close. Such a trade never has an eligible L2 slot.
	for (const fill of row.settlements) {
		if (fill.outcome !== "FILLED") continue;
		if (
			!(
				fill.quantity > 0 &&
				fill.price > 0 &&
				fill.fee >= 0 &&
				[fill.quantity, fill.price, fill.fee].every(Number.isFinite)
			) ||
			(fill.executedAt !== closeAt && fill.executedAt !== closeAt + 1)
		)
			throw Error("INVALID_SETTLEMENT");
		if (!active) {
			active = {
				entry: structuredClone(fill),
				openedAt: closeAt,
				scenario: scenarios[progress.rank++ % scenarios.length],
			};
		} else {
			const { entry } = active;
			if (
				fill.protection !== null ||
				fill.clientOrderId === entry.clientOrderId ||
				fill.quantity !== entry.quantity ||
				fill.executedAt <= entry.executedAt
			)
				throw Error("INVALID_SETTLEMENT");
			const position =
				relay.position ??
				positionOf(entry.protection, entry.quantity, entry.executedAt);
			relay = apply(relay, { ...publication, position: null });
			progress.trades.push({
				productId,
				position,
				entry,
				exit: structuredClone(fill),
				fast: relay.fast,
				slow: relay.slow,
			});
			active = null;
		}
	}
	let position = null;
	if (positionQuantity !== 0) {
		position = positionOf(
			row.protection,
			Math.abs(positionQuantity),
			row.lastTradeAt,
		);
		if (
			!active ||
			position.side !== (positionQuantity > 0 ? "LONG" : "SHORT") ||
			position.quantity !== active.entry.quantity ||
			position.enteredAt !== active.entry.executedAt ||
			row.averagePrice !== row.protection.averagePrice
		)
			throw Error("INVALID_POSITION");
	} else if (active || row.protection !== null) throw Error("INVALID_POSITION");
	if (relay.revision !== publication.revision)
		relay = apply(relay, { ...publication, position });
	else if (position) throw Error("INVALID_SETTLEMENT");
	return { relay, active };
}

export function createDayObserver() {
	let contexts = products.map((id) => ({
		relay: initialPaperStopContinuity(id),
		active: null,
	}));
	let rank = 0,
		pending = [];
	const trades = [],
		totals = { reads: 0, shared: 0, missing: 0 };
	function push({ book, decisions }) {
		const { revision, closeAt } = book;
		if (
			book.arm !== "C" ||
			revision !== contexts[0].relay.revision + 1 ||
			revision > count ||
			closeAt !== startAt + revision * intervalMs ||
			decisions.length !== products.length ||
			!products.every(
				(id, i) =>
					decisions[i]?.productId === id && decisions[i].closeAt === closeAt,
			)
		)
			throw Error("INVALID_STEP");
		const progress = { rank, trades: [], reads: 0, shared: 0, missing: 0 };
		const until = Math.min(closeAt + publicationDelayMs, endAt);
		const previous = contexts.map((ctx) => observe(ctx, until, progress));
		const next = previous.map((relay, i) =>
			publish(relay, contexts[i].active, decisions[i], progress),
		);
		pending = decisions
			.filter((row) => row.dueAt !== null)
			.map(({ productId, order, dueAt }) => ({
				productId,
				order: structuredClone(order),
				dueAt,
			}));
		contexts = next;
		rank = progress.rank;
		trades.push(...progress.trades);
		for (const key of Object.keys(totals)) totals[key] += progress[key];
		return { reads: progress.reads, shared: progress.shared };
	}
	function snapshot() {
		const open = contexts
			.filter((ctx) => ctx.active)
			.map(({ relay, active }) => ({
				productId: relay.productId,
				position: relay.position,
				entry: active.entry,
				fast: relay.fast,
				slow: relay.slow,
			}));
		return structuredClone({ trades, open, pending, ...totals });
	}
	return { push, snapshot };
}
