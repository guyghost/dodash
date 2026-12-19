// Every entry is identified by its actual fill, not the decision candle or size.
// Closing PnL includes the entry commission; an open position is marked once.
export function abcLedger(rows, entries, summary) {
	const open = new Map(),
		previous = new Map(),
		ledger = new Map();
	for (const row of rows) {
		const { productId, realizedPnl } = row;
		for (const fill of row.settlements) {
			if (fill.outcome !== "FILLED") continue;
			const prior = open.get(productId);
			if (prior) {
				prior.pnl = realizedPnl - prior.base;
				prior.closed = true;
				open.delete(productId);
			} else {
				const order = entries.get(`${productId}:${fill.clientOrderId}`);
				if (
					!order ||
					!Number.isSafeInteger(fill.executedAt) ||
					!(fill.price > 0)
				)
					throw Error("ENTRY");
				const side = order.side === "BUY" ? "LONG" : "SHORT";
				if (
					side === "SHORT" &&
					summary.shortEntry !== "OFF" &&
					order.strategyIds.join("+") === "breakout"
				)
					throw Error("VETO");
				const key = JSON.stringify([
					productId,
					side,
					fill.executedAt,
					fill.price,
				]);
				if (ledger.has(key)) throw Error("DUPLICATE_ENTRY");
				const trade = {
					key,
					side,
					productId,
					base: previous.get(productId) ?? 0,
					closed: false,
					pnl: 0,
				};
				open.set(productId, trade);
				ledger.set(key, trade);
			}
		}
		previous.set(productId, realizedPnl);
		if (open.has(productId) !== (row.positionQuantity !== 0))
			throw Error("POSITION");
	}
	for (const [id, t] of open) t.pnl = summary.byProduct[id].unrealized;
	const total = [...ledger.values()].reduce((s, t) => s + t.pnl, 0);
	if (
		ledger.size - open.size !== summary.portfolio.closed ||
		open.size !== summary.portfolio.open ||
		!(Math.abs(total - summary.portfolio.pnl) < 5e-8)
	)
		throw Error("BALANCE");
	return ledger;
}
export function abcDifference(before, after, left, right) {
	const changes = [...new Set([...left.keys(), ...right.keys()])].map((key) => {
		const a = left.get(key),
			b = right.get(key);
		return {
			key,
			group: a && b ? "common" : a ? "lost" : "added",
			before: a?.pnl ?? null,
			after: b?.pnl ?? null,
			closedBefore: a?.closed ?? null,
			closedAfter: b?.closed ?? null,
			delta: (b?.pnl ?? 0) - (a?.pnl ?? 0),
		};
	});
	const pnl = after.pnl - before.pnl;
	if (!(Math.abs(changes.reduce((n, t) => n + t.delta, 0) - pnl) < 5e-8))
		throw Error("DELTA");
	const groups = Object.fromEntries(
		["common", "lost", "added"].map((group) => {
			const items = changes.filter((t) => t.group === group);
			return [
				group,
				{ count: items.length, delta: items.reduce((n, t) => n + t.delta, 0) },
			];
		}),
	);
	const absolute = changes.reduce((n, t) => n + Math.abs(t.delta), 0);
	const largest = changes
		.filter((t) => t.delta !== 0)
		.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
		.slice(0, 3);
	return {
		pnl,
		maxDrawdown: after.maxDrawdown - before.maxDrawdown,
		fees: after.fees - before.fees,
		meanGrossExposure: after.meanGrossExposure - before.meanGrossExposure,
		groups,
		largest,
		topThreeShareOfAbsoluteChanges: absolute
			? largest.reduce((n, t) => n + Math.abs(t.delta), 0) / absolute
			: null,
		changes,
	};
}
