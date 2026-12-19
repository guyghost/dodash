import { projectSharpe } from "@dodash/models";

const sum = (a) => a.reduce((x, y) => x + y, 0);

// A0 opens from flat and closes in full. P1.1 requires a flat ending;
// P1.1b marks residual positions without manufacturing an exit.
export function stats(input, rows, products, prospective = false) {
	const { warmup, initialCapital, intervalMs, candles, broker } = input;
	if (
		!products.length ||
		!rows.length ||
		products.some(
			(id) => (candles[id].length - warmup) * products.length !== rows.length,
		)
	)
		throw Error("GRID");
	const capital = initialCapital * products.length;
	const anchor = candles[products[0]][warmup - 1].start + intervalMs;
	const curve = [{ at: anchor, equity: capital }];
	const cost = (1 + broker.feeBps / 10000) * (1 + broker.slippageBps / 10000);
	const book = new Map(
		products.map((id) => [id, { positionQuantity: 0, realizedPnl: 0 }]),
	);
	const results = [];
	let peak = capital,
		maxDrawdown = 0,
		fees = 0,
		turnover = 0,
		exposure = 0,
		entries = 0,
		filled = 0,
		expired = 0,
		cancelled = 0;
	for (let i = 0; i < rows.length; i += products.length) {
		const at = curve.at(-1).at + intervalMs;
		let equity = 0;
		for (const [j, id] of products.entries()) {
			const r = rows[i + j];
			if (r.productId !== id || r.closeAt !== at) throw Error("GRID");
			const prev = book.get(id);
			const fills = r.settlements.filter((s) => s.outcome === "FILLED");
			if (
				fills.length > (prospective ? 2 : 1) ||
				(!prospective &&
					r.dueAt !== null &&
					i + products.length === rows.length)
			)
				throw Error("UNSUPPORTED_SETTLEMENT");
			for (const f of fills) {
				fees += f.fee;
				turnover += f.price * f.quantity;
			}
			if (fills.length === 2) {
				// A pending opening can fill before a same-cycle MARKET close.
				const [entry, exit] = fills;
				if (
					prev.positionQuantity !== 0 ||
					r.positionQuantity !== 0 ||
					entry.parentClose !== at - intervalMs ||
					exit.parentClose !== at ||
					entry.quantity !== exit.quantity
				)
					throw Error("UNSUPPORTED_SETTLEMENT");
				entries++;
				results.push(r.realizedPnl - prev.realizedPnl);
			} else if (fills.length) {
				const [f] = fills;
				const entry = prev.positionQuantity === 0;
				const quantity = Math.abs(
					entry ? r.positionQuantity : prev.positionQuantity,
				);
				if (
					(!entry && r.positionQuantity !== 0) ||
					!(Math.abs(quantity - f.quantity) < 5e-10)
				)
					throw Error("UNSUPPORTED_SETTLEMENT");
				if (entry) entries++;
				else results.push(r.realizedPnl - prev.realizedPnl);
			} else if (r.positionQuantity !== prev.positionQuantity)
				throw Error("UNSUPPORTED_SETTLEMENT");
			for (const s of r.settlements) {
				if (s.outcome === "EXPIRED") expired++;
				else if (s.outcome === "CANCELLED") cancelled++;
				else if (s.parentClose < at) filled++;
			}
			equity += r.equity;
			exposure +=
				Math.abs(r.positionQuantity) *
				candles[id][warmup + curve.length - 1].close;
			book.set(id, r);
		}
		curve.push({ at, equity });
		peak = Math.max(peak, equity);
		maxDrawdown = Math.max(maxDrawdown, 1 - equity / peak);
	}
	let open = 0,
		unrealized = 0,
		reservation = 0,
		pending = 0;
	for (const [id, r] of book) {
		if (r.positionQuantity !== 0) {
			if (!prospective) throw Error("OPEN_POSITION");
			open++;
			// The broker already includes entry fees in the long/short basis.
			unrealized +=
				r.positionQuantity * (candles[id].at(-1).close - r.averagePrice);
		}
		if (r.dueAt !== null) {
			if (!Number.isFinite(r.reservation) || r.reservation < 0)
				throw Error("INVALID_RESERVATION");
			pending++;
			reservation += r.reservation;
		}
	}
	const closed = results.length;
	const realized = sum(results);
	const pnl = curve.at(-1).equity - capital;
	if (
		entries !== closed + open ||
		!(Math.abs(realized + unrealized - pnl) < 5e-8)
	)
		throw Error("PNL_MISMATCH");
	const wins = results.filter((x) => x > 0),
		loss = -sum(results.filter((x) => x < 0));
	const limits = filled + expired + cancelled;
	const buyHoldPnl = sum(
		products.map(
			(id) =>
				initialCapital *
				(candles[id].at(-1).close / (candles[id][warmup - 1].close * cost) - 1),
		),
	);
	return {
		capital,
		pnl,
		totalReturn: pnl / capital,
		realized,
		unrealized,
		...(prospective ? { open, reservation } : {}),
		fees,
		closed,
		wins: wins.length,
		winRate: closed ? wins.length / closed : null,
		expectancy: closed ? (prospective ? realized : pnl) / closed : null,
		profitFactor: loss ? sum(wins) / loss : null,
		maxDrawdown,
		turnover: turnover / capital,
		meanGrossExposure: exposure / (curve.length - 1) / capital,
		limits: {
			filled,
			expired,
			cancelled,
			...(prospective ? { pending } : {}),
			fillRate: limits ? filled / limits : null,
			expiryRate: limits ? expired / limits : null,
			cancelRate: limits ? cancelled / limits : null,
		},
		sharpe: projectSharpe(curve, { kind: "CALENDAR_365", intervalMs }),
		buyHoldPnl,
	};
}
