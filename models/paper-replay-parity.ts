import type {
	PaperReplayParityInput,
	PaperReplayParityReport,
	ParityCode,
	ParityDifference,
	ParityManifest,
	ParityRow,
	ParitySettlement,
	ParitySummary,
	ParityTotals,
	ParityTrace,
} from "./paper-replay-parity.types.js";

const emptyTotals = (): ParityTotals => ({
	orders: 0,
	rejected: 0,
	filled: 0,
	expired: 0,
	cancelled: 0,
	marketFills: 0,
	fees: 0,
	cash: null,
	equity: null,
	pnl: null,
	realizedPnl: null,
});
const emptySummary = (): ParitySummary => ({
	compared: 0,
	divergentRows: 0,
	counts: {},
	first: null,
	firstByCode: {},
	agent: emptyTotals(),
	replay: emptyTotals(),
});
const key = (id: string, time: number) => `${id}:${time}`;
const validTime = (t: number) => Number.isSafeInteger(t) && t >= 0;
const positive = (n: number) => Number.isFinite(n) && n > 0;
function validManifest(m: ParityManifest) {
	return (
		(m.scope === "PRODUCT" || m.scope === "PORTFOLIO") &&
		(m.priorStop === undefined ||
			(m.priorStop?.agent === "STOP_FIRST" &&
				(m.priorStop.replay === "EVALUATE_ALWAYS" ||
					(m.priorStop.replay === "STOP_FIRST" &&
						m.dailyRisk?.replay === "PREVIOUS_MARK")))) &&
		(m.dailyRisk === undefined ||
			(m.dailyRisk?.agent === "PREVIOUS_MARK" &&
				(m.dailyRisk.replay === "CURRENT_CLOSE" ||
					(m.dailyRisk.replay === "PREVIOUS_MARK" &&
						m.passiveAnchor?.replay === "SETTLEMENT_CLOSE" &&
						m.market?.replay === "PAPER_WAKE")))) &&
		(m.passiveAnchor === undefined ||
			(m.passiveAnchor?.agent === "SETTLEMENT_CLOSE" &&
				(m.passiveAnchor.replay === "FILL_PRICE" ||
					(m.passiveAnchor.replay === "SETTLEMENT_CLOSE" &&
						m.market?.replay === "PAPER_WAKE")))) &&
		(m.market === undefined ||
			(m.market?.agent === "PAPER_WAKE" &&
				m.market.wakeOffsetMs === 1 &&
				["NEXT_OPEN", "PAPER_WAKE"].includes(m.market.replay))) &&
		m.convention === "NEXT_PRIMARY_CLOSE" &&
		m.intervalMs === 300000 &&
		validTime(m.firstClose) &&
		Number.isSafeInteger(m.count) &&
		m.count > 0 &&
		validTime(m.firstClose + m.count * m.intervalMs) &&
		positive(m.initialCapital) &&
		m.products.length > 0 &&
		m.products.every((id) => id.trim().length > 0) &&
		new Set(m.products).size === m.products.length &&
		!!m.datasetHash &&
		!!m.configHash &&
		positive(m.portfolioRisk.maxGrossExposure) &&
		positive(m.portfolioRisk.maxDailyLoss)
	);
}
function sameManifest(m: ParityManifest, t: ParityManifest) {
	return (
		t.priorStop?.agent === m.priorStop?.agent &&
		t.priorStop?.replay === m.priorStop?.replay &&
		t.dailyRisk?.agent === m.dailyRisk?.agent &&
		t.dailyRisk?.replay === m.dailyRisk?.replay &&
		t.passiveAnchor?.agent === m.passiveAnchor?.agent &&
		t.passiveAnchor?.replay === m.passiveAnchor?.replay &&
		t.market?.agent === m.market?.agent &&
		t.market?.replay === m.market?.replay &&
		t.market?.wakeOffsetMs === m.market?.wakeOffsetMs &&
		t.configHash === m.configHash &&
		t.datasetHash === m.datasetHash &&
		t.scope === m.scope &&
		m.products.length === t.products.length &&
		m.products.every((p, i) => t.products[i] === p) &&
		t.firstClose === m.firstClose &&
		t.count === m.count &&
		t.intervalMs === m.intervalMs &&
		t.convention === m.convention &&
		t.initialCapital === m.initialCapital &&
		t.portfolioRisk.maxDailyLoss === m.portfolioRisk.maxDailyLoss &&
		t.portfolioRisk.maxGrossExposure === m.portfolioRisk.maxGrossExposure
	);
}
function validProtection(p: ParityRow["protection"]) {
	return (
		p === null ||
		(!!p &&
			(p.side === "LONG" || p.side === "SHORT") &&
			[
				p.averagePrice,
				p.extremePrice,
				p.stopLossPrice,
				p.takeProfitPrice,
			].every(positive) &&
			(p.enteredAt === null || validTime(p.enteredAt)))
	);
}
function validSettlement(s: ParitySettlement) {
	if (
		!validTime(s.parentClose) ||
		!s.clientOrderId ||
		!validProtection(s.protection)
	)
		return false;
	if (s.outcome === "FILLED")
		return (
			s.reason === null &&
			s.executedAt !== null &&
			validTime(s.executedAt) &&
			s.executedAt >= s.parentClose &&
			s.price !== null &&
			positive(s.price) &&
			s.quantity !== null &&
			positive(s.quantity) &&
			s.referencePrice !== null &&
			positive(s.referencePrice) &&
			s.fee !== null &&
			Number.isFinite(s.fee) &&
			s.fee >= 0
		);
	return (
		((s.outcome === "EXPIRED" && s.reason === "LIMIT_NOT_CROSSED") ||
			(s.outcome === "CANCELLED" && !!s.reason)) &&
		[s.price, s.quantity, s.fee, s.executedAt, s.referencePrice].every(
			(x) => x === null,
		)
	);
}
function validRow(r: ParityRow) {
	const o = r.order;
	return (
		[
			r.cash,
			r.positionQuantity,
			r.averagePrice,
			r.equity,
			r.realizedPnl,
			r.dailyPnl,
			r.reservation,
		].every(Number.isFinite) &&
		r.reservation >= 0 &&
		(r.grossExposure === null ||
			(Number.isFinite(r.grossExposure) && r.grossExposure >= 0)) &&
		validProtection(r.protection) &&
		(r.lastTradeAt === null || validTime(r.lastTradeAt)) &&
		(r.dueAt === null || validTime(r.dueAt)) &&
		Array.isArray(r.signals) &&
		r.signals.every(
			(s) =>
				s.strategyId &&
				s.reasonCode &&
				["HOLD", "BUY", "SELL"].includes(s.side) &&
				Number.isFinite(s.confidence) &&
				Number.isFinite(s.suggestedSize),
		) &&
		Array.isArray(r.settlements) &&
		r.settlements.every(validSettlement) &&
		["APPROVED", "REJECTED", "NO_ACTION"].includes(r.admission) &&
		(r.admission === "REJECTED" ? !!r.rejection : r.rejection === null) &&
		(o === null
			? r.admission !== "APPROVED"
			: !!o &&
				r.admission !== "NO_ACTION" &&
				!!o.clientOrderId &&
				positive(o.quantity) &&
				(o.side === "BUY" || o.side === "SELL") &&
				(o.type === "MARKET"
					? o.limitPrice === null
					: o.type === "LIMIT" &&
						o.limitPrice !== null &&
						positive(o.limitPrice)))
	);
}
function observe(
	summary: ParityTotals,
	row: ParityRow,
	isLast: boolean,
	capital: number,
	marketIds: Set<string>,
) {
	if (row.order) summary.orders++;
	if (row.admission === "REJECTED") summary.rejected++;
	for (const s of row.settlements) {
		if (s.outcome === "FILLED") {
			summary.filled++;
			summary.fees += s.fee ?? 0;
			if (marketIds.has(s.clientOrderId)) summary.marketFills++;
		} else if (s.outcome === "EXPIRED") summary.expired++;
		else summary.cancelled++;
	}
	if (isLast) {
		summary.cash = row.cash;
		summary.equity = row.equity;
		summary.pnl = row.equity - capital;
		summary.realizedPnl = row.realizedPnl;
	}
}
function total(parts: ParityTotals[]) {
	const result = emptyTotals();
	for (const k of [
		"orders",
		"rejected",
		"filled",
		"expired",
		"cancelled",
		"fees",
		"marketFills",
	] as const)
		result[k] = parts.reduce((n, v) => n + v[k], 0);
	for (const k of ["cash", "equity", "pnl", "realizedPnl"] as const)
		if (parts.every((v) => v[k] !== null))
			result[k] = parts.reduce((n, v) => n + (v[k] ?? 0), 0);
	return result;
}

type Issue = (code: ParityCode, message: string) => void;
function indexTrace(
	m: ParityManifest,
	trace: ParityTrace,
	side: "agent" | "replay",
	byProduct: Record<string, ParitySummary>,
	issue: Issue,
) {
	const index = new Map<string, ParityRow>();
	const orders = new Map<string, ParityRow>();
	const marketIds = new Set<string>();
	const settled = new Set<string>();
	if (!sameManifest(m, trace.manifest) || !trace.version.trim())
		issue("INPUT", side);
	if (
		trace.orchestration !==
		(m.scope === "PORTFOLIO" ? "SYNCHRONIZED" : "INDEPENDENT")
	)
		issue("UNSUPPORTED_PORTFOLIO", side);
	const final = m.firstClose + (m.count - 1) * m.intervalMs;
	for (const r of trace.rows) {
		const id = key(r.productId, r.closeAt);
		if (
			!m.products.includes(r.productId) ||
			!validTime(r.closeAt) ||
			r.closeAt < m.firstClose ||
			r.closeAt > final ||
			(r.closeAt - m.firstClose) % m.intervalMs ||
			index.has(id) ||
			!validRow(r)
		) {
			issue("COVERAGE", `${side}:${id}:INVALID_ROW`);
			continue;
		}
		if ((r.grossExposure === null) !== (m.scope === "PRODUCT"))
			issue("UNSUPPORTED_PORTFOLIO", `${side}:${id}`);
		index.set(id, r);
		if (r.order) {
			const client = r.order.clientOrderId;
			if (orders.has(client))
				issue("COVERAGE", `${side}:${id}:DUPLICATE_ORDER`);
			orders.set(client, r);
			if (r.order.type === "MARKET") marketIds.add(client);
		}
		if (
			(r.order?.type === "LIMIT" && r.admission === "APPROVED"
				? r.closeAt + m.intervalMs
				: null) !== r.dueAt
		)
			issue("COVERAGE", `${side}:${id}:DUE`);
	}
	for (const [id, r] of index) {
		if (side === "replay" && m.dailyRisk) {
			const first = r.closeAt === m.firstClose;
			const required =
				m.dailyRisk.replay === "PREVIOUS_MARK" &&
				(first || r.closeAt % 86_400_000 === 0);
			const opening = r.dailyOpening;
			const prior = index.get(key(r.productId, r.closeAt - m.intervalMs));
			if (
				required !== (opening !== undefined) ||
				(opening &&
					(!Number.isFinite(opening.beforeRiskPnl) ||
						opening.publishedPnl !== r.dailyPnl ||
						opening.previousCash !== (first ? m.initialCapital : prior?.cash) ||
						opening.previousQuantity !==
							(first ? 0 : prior?.positionQuantity) ||
						opening.openingEquity !==
							(first ? m.initialCapital : prior?.equity) ||
						(first
							? opening.previousMark !== null
							: opening.previousMark?.candleClosedAt !== prior?.closeAt ||
								!positive(opening.previousMark?.price ?? 0)) ||
						Math.abs(r.equity - opening.openingEquity - r.dailyPnl) > 1e-8))
			)
				issue("COVERAGE", `${side}:${id}:DAILY_OPENING`);
		}
		observe(
			byProduct[r.productId]![side],
			r,
			r.closeAt === final,
			m.initialCapital,
			marketIds,
		);
		for (const s of r.settlements) {
			const parent = orders.get(s.clientOrderId);
			if (m.market && parent?.order?.type === "MARKET") {
				const immediate = m.market[side] === "PAPER_WAKE";
				if (
					r.closeAt !== s.parentClose + (immediate ? 0 : m.intervalMs) ||
					s.executedAt !==
						s.parentClose + (immediate ? m.market.wakeOffsetMs : 0)
				)
					issue("INPUT", `${side}:${id}:MARKET_CLOCK`);
			}
			if (
				parent?.admission !== "APPROVED" ||
				parent.productId !== r.productId ||
				parent.closeAt !== s.parentClose ||
				s.parentClose > r.closeAt ||
				settled.has(s.clientOrderId) ||
				(s.executedAt !== null && s.executedAt > r.closeAt + 1) ||
				(parent.order?.type === "MARKET" &&
					(s.outcome !== "FILLED" ||
						r.closeAt > s.parentClose + m.intervalMs)) ||
				(parent.order?.type === "LIMIT" && parent.dueAt !== r.closeAt)
			)
				issue("COVERAGE", `${side}:${id}:PARENT`);
			settled.add(s.clientOrderId);
		}
	}
	for (const [client, r] of orders) {
		if (
			r.admission === "APPROVED" &&
			!settled.has(client) &&
			(r.closeAt !== final ||
				(r.order?.type === "MARKET" &&
					(side === "agent" || m.market?.replay === "PAPER_WAKE")))
		)
			issue("COVERAGE", `${side}:${key(r.productId, r.closeAt)}:UNRESOLVED`);
	}
	return index;
}

// L'identité technique est contrôlée dans chaque trace, jamais comparée entre deux moteurs.
function compareRow(
	a: ParityRow,
	b: ParityRow,
	record: (d: ParityDifference) => void,
) {
	let phase: ParityDifference["phase"] = "SETTLEMENT";
	function check(
		code: ParityCode,
		field: string,
		x: unknown,
		y: unknown,
		tolerance = 0,
	) {
		if (x === y) return;
		const delta = typeof x === "number" && typeof y === "number" ? x - y : null;
		if (delta !== null && Math.abs(delta) <= tolerance) return;
		record({
			productId: a.productId,
			closeAt: a.closeAt,
			phase,
			code,
			field,
			agent: x,
			replay: y,
			delta,
		});
	}
	function protection(
		prefix: string,
		x: ParityRow["protection"],
		y: ParityRow["protection"],
	) {
		if (!x || !y) {
			check("PROTECTION", prefix, x, y);
			return;
		}
		for (const field of [
			"side",
			"enteredAt",
			"averagePrice",
			"extremePrice",
			"stopLossPrice",
			"takeProfitPrice",
		] as const)
			check(
				"PROTECTION",
				`${prefix}.${field}`,
				x[field],
				y[field],
				field === "enteredAt" ? 0 : 1e-8,
			);
	}
	check(
		"SETTLEMENT",
		"settlements.length",
		a.settlements.length,
		b.settlements.length,
	);
	for (const [i, x] of a.settlements.entries()) {
		const y = b.settlements.find((item) => item.parentClose === x.parentClose);
		if (!y) {
			check("SETTLEMENT", `settlements[${i}].parentClose`, x.parentClose, null);
			continue;
		}
		check("SETTLEMENT", `settlements[${i}].rank`, i, b.settlements.indexOf(y));
		const name = `settlements[${i}]`;
		for (const field of ["outcome", "reason"] as const)
			check("SETTLEMENT", `${name}.${field}`, x[field], y[field]);
		check(
			x.executedAt !== null && x.executedAt < x.parentClose + 300000
				? "MARKET_REFERENCE"
				: "SETTLEMENT",
			`${name}.referencePrice`,
			x.referencePrice,
			y.referencePrice,
			1e-8,
		);
		check("EXECUTION_TIME", `${name}.executedAt`, x.executedAt, y.executedAt);
		check("SETTLEMENT", `${name}.quantity`, x.quantity, y.quantity, 1e-9);
		check("SETTLEMENT", `${name}.price`, x.price, y.price, 1e-8);
		check("COST", `${name}.fee`, x.fee, y.fee, 1e-8);
		protection(`${name}.protection`, x.protection, y.protection);
	}
	phase = "DECISION";
	check("SIGNAL", "signals.length", a.signals.length, b.signals.length);
	for (const [i, x] of a.signals.entries()) {
		const y = b.signals[i];
		if (!y) continue;
		for (const k of [
			"strategyId",
			"side",
			"reasonCode",
			"confidence",
			"suggestedSize",
		] as const)
			check(
				"SIGNAL",
				`signals[${i}].${k}`,
				x[k],
				y[k],
				k === "suggestedSize" ? 1e-9 : 0,
			);
	}
	check("ORDER", "order.type", a.order?.type ?? null, b.order?.type ?? null);
	if (a.order && b.order) {
		check("ORDER", "order.side", a.order.side, b.order.side);
		check("ORDER", "order.quantity", a.order.quantity, b.order.quantity, 1e-9);
		check(
			"ORDER",
			"order.limitPrice",
			a.order.limitPrice,
			b.order.limitPrice,
			1e-8,
		);
	}
	phase = "ADMISSION";
	check("RISK", "admission", a.admission, b.admission);
	check("RISK", "rejection", a.rejection, b.rejection);
	check("RESERVATION", "dueAt", a.dueAt, b.dueAt);
	check("RESERVATION", "reservation", a.reservation, b.reservation, 1e-8);
	check("RESERVATION", "grossExposure", a.grossExposure, b.grossExposure, 1e-8);
	phase = "BOOK";
	check("EXECUTION_TIME", "lastTradeAt", a.lastTradeAt, b.lastTradeAt);
	protection("protection", a.protection, b.protection);
	for (const field of [
		"cash",
		"positionQuantity",
		"averagePrice",
		"equity",
		"realizedPnl",
		"dailyPnl",
	] as const)
		check(
			"BOOK",
			field,
			a[field],
			b[field],
			field === "positionQuantity" ? 1e-9 : 1e-8,
		);
}

export function comparePaperReplayParity({
	manifest: m,
	agent,
	replay,
}: PaperReplayParityInput): PaperReplayParityReport {
	const report: PaperReplayParityReport = {
		...emptySummary(),
		manifest: m,
		versions: { agent: agent.version, replay: replay.version },
		expected: m.count * m.products.length,
		status: "INCOMPLETE",
		byProduct: Object.fromEntries(m.products.map((id) => [id, emptySummary()])),
		issues: {},
		examples: [],
	};
	const examples: string[] = [];
	report.examples = examples;
	const issue: Issue = (code, message) => {
		report.issues[code] = (report.issues[code] ?? 0) + 1;
		if (examples.length < 10) examples.push(message);
	};
	if (!validManifest(m)) {
		issue("INPUT", "MANIFEST");
		return report;
	}
	const left = indexTrace(m, agent, "agent", report.byProduct, issue);
	const right = indexTrace(m, replay, "replay", report.byProduct, issue);
	for (let i = 0; i < m.count; i++)
		for (const productId of m.products) {
			const id = key(productId, m.firstClose + i * m.intervalMs);
			const a = left.get(id),
				b = right.get(id);
			if (!a || !b) {
				issue("COVERAGE", `${id}:${!a ? "agent" : "replay"}:MISSING`);
				continue;
			}
			const product = report.byProduct[productId]!;
			report.compared++;
			product.compared++;
			const codes = new Set<ParityCode>();
			compareRow(a, b, (d) => {
				if (codes.has(d.code)) return;
				codes.add(d.code);
				for (const s of [product, report]) {
					s.first ??= d;
					s.firstByCode[d.code] ??= d;
					s.counts[d.code] = (s.counts[d.code] ?? 0) + 1;
				}
			});
			if (codes.size) {
				report.divergentRows++;
				product.divergentRows++;
			}
		}
	for (const side of ["agent", "replay"] as const)
		report[side] = total(Object.values(report.byProduct).map((p) => p[side]));
	if (!report.agent.orders || !report.replay.orders)
		issue("COVERAGE", "NO_ORDER");
	if (!Object.keys(report.issues).length)
		report.status = report.divergentRows ? "DIVERGENT" : "MATCH";
	return report;
}
