import {
	initialPaperStopContinuity,
	nextPaperStopContinuitySlot,
	normalizePaperPositionProtection,
	resolveDayStopContinuity,
	resolveHandoffStopContinuity,
	resolvePaperStopHandoff,
	STOP_DAY,
	STOP_HANDOFF_DELAY_MS,
} from "@dodash/models";
import { syntheticStopFrame } from "./paper-stop-comparison.mjs";

const scenarios = ["SUSTAINED", "REBOUND", "CLEAR", "GAP", "THIN"];
const { products, startAt, endAt, intervalMs, count, publicationDelayMs } =
	STOP_DAY;
function apply(state, event, progress) {
	const next = progress.resolve(state, event);
	if (next.status === "failed") throw Error(next.code);
	return next;
}

// No settlement or forthcoming protection is available to this loop.
function observe({ relay, active }, until, counters) {
	for (;;) {
		const slotAt = nextPaperStopContinuitySlot(relay);
		if (slotAt === null || slotAt >= until) return relay;
		const { revision, productId, position, slow } = relay;
		// Do not generate a quote until dispatch. Only consult the new publication
		// when its timestamp is already reached at the planned departure.
		const transfer = counters.boundaries;
		const timing = { slotAt, publishedAt: until, renewed: false };
		if (transfer && slotAt + STOP_HANDOFF_DELAY_MS >= until) {
			return relay;
		}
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
		let usable = frame && frame.receivedAt < until;
		if (transfer) {
			if (frame && frame.sentAt !== slotAt + STOP_HANDOFF_DELAY_MS)
				throw Error("INVALID_DISPATCH");
			const disposition = resolvePaperStopHandoff({
				...timing,
				receivedAt: frame?.receivedAt ?? null,
			});
			if (disposition !== "BEFORE" && disposition !== "MISS")
				throw Error("INVALID_BOUNDARY");
			usable = disposition === "BEFORE";
			counters.attempts.push({
				...identity,
				shared: slow.nextAt === slotAt,
				sentAt: slotAt + STOP_HANDOFF_DELAY_MS,
				bookAt: frame?.raw.time ?? null,
				receivedAt: frame?.receivedAt ?? null,
				stop: position.stop,
			});
		}
		if (usable)
			relay = apply(relay, { type: "BOOK", ...identity, ...frame }, counters);
		else {
			counters.missing++;
			relay = apply(relay, { type: "MISS", ...identity }, counters);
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
			relay = apply(relay, { ...publication, position: null }, progress);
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
		relay = apply(relay, { ...publication, position }, progress);
	else if (position) throw Error("INVALID_SETTLEMENT");
	return { relay, active };
}

export function createDayObserver() {
	return createObserver(false);
}
export function createHandoffObserver() {
	return createObserver(true);
}
function createObserver(handoff) {
	const resolve = handoff
		? resolveHandoffStopContinuity
		: resolveDayStopContinuity;
	const boundaries = [],
		attempts = [];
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
		const progress = {
			resolve,
			rank,
			trades: [],
			reads: 0,
			shared: 0,
			missing: 0,
			boundaries: handoff ? [] : null,
			attempts: [],
		};
		const until = Math.min(closeAt + publicationDelayMs, endAt);
		const previous = contexts.map((ctx) => observe(ctx, until, progress));
		const next = previous.map((relay, i) =>
			publish(relay, contexts[i].active, decisions[i], progress),
		);
		if (handoff)
			previous.forEach((relay, i) => {
				const slotAt = nextPaperStopContinuitySlot(relay);
				if (slotAt === null || slotAt >= until) return;
				const published = next[i].relay;
				const action = resolvePaperStopHandoff({
					slotAt,
					publishedAt: until,
					renewed: published.position !== null,
				});
				if (
					(action !== "RENEW" && action !== "CANCEL") ||
					(action === "RENEW" &&
						nextPaperStopContinuitySlot(published) !== slotAt)
				)
					throw Error("INVALID_BOUNDARY");
				progress.boundaries.push({
					productId: relay.productId,
					slotAt,
					action,
					revision,
					publishedAt: until,
				});
			});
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
		if (handoff) {
			boundaries.push(...progress.boundaries);
			attempts.push(...progress.attempts);
		}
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
		return structuredClone({
			trades,
			open,
			pending,
			...totals,
			...(handoff ? { boundaries, attempts } : {}),
		});
	}
	return { push, snapshot };
}
