import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import type {
	DashboardArm,
	DashboardBatch,
	DashboardInput,
	DashboardManifest,
	DashboardMetrics,
	DashboardPortfolio,
	DashboardProduct,
	DashboardProposal,
	DashboardResult,
	DashboardRow,
	DashboardStage,
	DashboardStrategy,
	DashboardView,
} from "./paper-abc-dashboard.types.js";
import type { ParityRow } from "./paper-replay-parity.types.js";

export type * from "./paper-abc-dashboard.types.js";

const arms = ["A", "B", "C"] as const;
const {
	products,
	firstClose,
	intervalMs,
	initialUsdPerProduct,
	arms: protocol,
} = ABC_CONTINUOUS;
export const ABC_DASHBOARD = Object.freeze({
	runId: "ABC-DEMO-v1",
	source: "SYNTHETIC",
	version: "P1.7d-v1",
	firstClose,
	intervalMs,
	count: 144,
	products,
	initialUsdPerProduct,
	configHashes: Object.freeze({
		A: protocol.A.configHash,
		B: protocol.B.configHash,
		C: protocol.C.configHash,
	}),
} satisfies DashboardManifest);
export const DASHBOARD_INITIAL_CURSOR = 96;

function check(ok: unknown): asserts ok {
	if (!ok) throw Error("INVALID");
}

/** Whitelist the public trace at generation time. Never spread a replay book or decision. */
export function dashboardStage(
	arm: DashboardArm,
	marketHash: string,
	result: {
		next: {
			arm: DashboardArm;
			revision: number;
			closeAt: number;
			configHash: string;
		};
		decisions: readonly ParityRow[];
		omitted: readonly {
			productId: string;
			quantity: number;
			strategyIds: readonly string[];
		}[];
	},
): DashboardStage {
	const { revision, closeAt, configHash } = result.next;
	check(
		result.next.arm === arm && configHash === ABC_DASHBOARD.configHashes[arm],
	);
	return {
		arm,
		marketHash,
		runId: ABC_DASHBOARD.runId,
		revision,
		closeAt,
		configHash,
		decisions: result.decisions.map((row) => {
			check(row.closeAt === closeAt);
			const {
				productId,
				equity,
				positionQuantity,
				averagePrice,
				realizedPnl,
				admission,
				reservation,
				dueAt,
				order,
			} = row;
			return {
				productId,
				equity,
				positionQuantity,
				averagePrice,
				realizedPnl,
				admission,
				reservation,
				dueAt,
				order: order && {
					clientOrderId: order.clientOrderId,
					quantity: order.quantity,
					side: order.side,
				},
				signals: row.signals.map(({ strategyId, side }) => ({
					strategyId,
					side,
				})),
				settlements: row.settlements.map(
					({
						clientOrderId,
						parentClose,
						outcome,
						referencePrice,
						price,
						quantity,
						fee,
					}) => ({
						clientOrderId,
						parentClose,
						outcome,
						referencePrice,
						price,
						quantity,
						fee,
					}),
				),
			};
		}),
		omitted: result.omitted.map(({ productId, quantity, strategyIds }) => {
			check(strategyIds.length === 1 && strategyIds[0] === "breakout");
			return {
				arm,
				closeAt,
				productId,
				quantity,
				strategyId: strategyIds[0],
				side: "SELL",
			};
		}),
	};
}

const strategyIds = ["breakout", "ema-cross", "rsi-reversion"];
const positive = (n: unknown): n is number =>
	typeof n === "number" && Number.isFinite(n) && n > 0;
const matches = (a: number, b: number) => Math.abs(a - b) < 5e-8;
const nonnegative = (n: number | null): n is number =>
	n !== null && Number.isFinite(n) && n >= 0;
const hash = (s: string) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
function manifestValid(m: DashboardManifest) {
	const ref = ABC_DASHBOARD;
	return (
		m.source === ref.source &&
		m.version === ref.version &&
		m.runId === ref.runId &&
		m.firstClose === firstClose &&
		m.intervalMs === intervalMs &&
		m.count === ref.count &&
		m.initialUsdPerProduct === initialUsdPerProduct &&
		Array.isArray(m.products) &&
		m.products.length === products.length &&
		products.every((p, i) => p === m.products[i]) &&
		Object.keys(m.configHashes).length === arms.length &&
		arms.every((arm) => m.configHashes[arm] === ref.configHashes[arm])
	);
}

function total(initial: number) {
	const strategies: DashboardStrategy[] = strategyIds.map((strategyId) => ({
		strategyId,
		buy: 0,
		sell: 0,
		hold: 0,
		omitted: 0,
	}));
	return {
		initial,
		peak: initial,
		maxDrawdown: 0,
		closed: 0,
		wins: 0,
		gains: 0,
		losses: 0,
		fees: 0,
		slippage: 0 as number | null,
		fills: 0,
		rejected: 0,
		omitted: 0,
		strategies,
	};
}
type Total = ReturnType<typeof total>;
function account() {
	return {
		total: total(initialUsdPerProduct * products.length),
		pockets: products.map((productId) => ({
			productId,
			total: total(initialUsdPerProduct),
			last: null as DashboardRow | null,
		})),
		orders: new Set<string>(),
		settlements: new Set<string>(),
	};
}
type Account = ReturnType<typeof account>;
function metrics(
	t: Total,
	capital: number,
	realized: number,
	unrealized: number,
	open: number,
	pending: number,
	reservation: number,
): DashboardMetrics {
	const pnl = capital - t.initial;
	check(matches(realized + unrealized, pnl));
	t.peak = Math.max(t.peak, capital);
	t.maxDrawdown = Math.max(t.maxDrawdown, 1 - capital / t.peak);
	const {
		closed,
		wins,
		fees,
		slippage,
		fills,
		rejected,
		omitted,
		maxDrawdown,
	} = t;
	const profitFactor = t.losses ? t.gains / t.losses : null;
	check(
		[fees, slippage ?? 0, reservation, profitFactor ?? 0, maxDrawdown].every(
			Number.isFinite,
		),
	);
	return {
		capital,
		pnl,
		realized,
		unrealized,
		open,
		pending,
		reservation,
		maxDrawdown,
		closed,
		wins,
		fees,
		slippage,
		fills,
		rejected,
		omitted,
		winRate: closed ? wins / closed : null,
		winRateReason: closed ? null : "NO_CLOSED",
		profitFactor,
		profitFactorReason: t.losses ? null : closed ? "NO_LOSSES" : "NO_CLOSED",
		strategies: t.strategies.map((s) => ({ ...s })),
	};
}

function decision(
	row: DashboardRow,
	previous: DashboardRow | null,
	closeAt: number,
	book: Account,
	totals: Total[],
) {
	const {
		admission,
		order,
		dueAt,
		positionQuantity,
		averagePrice,
		reservation,
		signals,
		settlements,
	} = row;
	check(
		[row.equity, row.realizedPnl, positionQuantity].every(Number.isFinite) &&
			nonnegative(reservation),
	);
	check(positionQuantity === 0 ? averagePrice === 0 : positive(averagePrice));
	check(
		admission === "NO_ACTION" ||
			admission === "APPROVED" ||
			admission === "REJECTED",
	);
	check(admission === "NO_ACTION" ? order === null : !!order);
	check(
		dueAt === null
			? reservation === 0
			: dueAt === closeAt + intervalMs && admission === "APPROVED",
	);
	if (order) {
		check(
			typeof order.clientOrderId === "string" &&
				order.clientOrderId.length > 0 &&
				!book.orders.has(order.clientOrderId) &&
				positive(order.quantity) &&
				(order.side === "BUY" || order.side === "SELL"),
		);
		book.orders.add(order.clientOrderId);
	}
	if (admission === "REJECTED") for (const t of totals) t.rejected++;
	check(Array.isArray(signals) && Array.isArray(settlements));
	const seen = new Set<string>();
	for (const s of signals) {
		const index = strategyIds.indexOf(s.strategyId);
		check(
			index >= 0 &&
				!seen.has(s.strategyId) &&
				(s.side === "BUY" || s.side === "SELL" || s.side === "HOLD"),
		);
		seen.add(s.strategyId);
		for (const t of totals)
			t.strategies[index]![
				s.side === "BUY" ? "buy" : s.side === "SELL" ? "sell" : "hold"
			]++;
	}
	// Each outstanding limit settles once, before any immediate order. The A0
	// broker opens from flat and closes in full, possibly both at this close.
	const parents = [];
	if (previous?.dueAt === closeAt)
		parents.push({ at: closeAt - intervalMs, order: previous.order! });
	if (admission === "APPROVED" && dueAt === null)
		parents.push({ at: closeAt, order: order! });
	check(parents.length === settlements.length);
	let quantity = previous?.positionQuantity ?? 0;
	let basis = previous?.averagePrice ?? 0;
	let realized = previous?.realizedPnl ?? 0;
	let closed = false;
	for (const [i, settlement] of settlements.entries()) {
		const {
			clientOrderId,
			parentClose,
			outcome,
			price,
			fee,
			quantity: size,
			referencePrice,
		} = settlement;
		const parent = parents[i]!;
		check(
			typeof clientOrderId === "string" &&
				clientOrderId.length > 0 &&
				!book.settlements.has(clientOrderId) &&
				parentClose === parent.at,
		);
		book.settlements.add(clientOrderId);
		if (outcome !== "FILLED") {
			check(
				parentClose < closeAt &&
					(outcome === "EXPIRED" || outcome === "CANCELLED") &&
					fee === null &&
					price === null &&
					size === null &&
					referencePrice === null,
			);
			continue;
		}
		check(
			positive(price) &&
				positive(size) &&
				size === parent.order.quantity &&
				nonnegative(fee) &&
				(referencePrice === null || positive(referencePrice)),
		);
		const direction = parent.order.side === "BUY" ? 1 : -1;
		const slip =
			referencePrice === null || clientOrderId !== parent.order.clientOrderId
				? null
				: direction * (price - referencePrice) * size;
		for (const t of totals) {
			t.fills++;
			t.fees += fee;
			t.slippage =
				slip === null || t.slippage === null ? null : t.slippage + slip;
		}
		if (quantity === 0) {
			check(!closed);
			quantity = direction * size;
			basis = (size * price + direction * fee) / size;
		} else {
			check(quantity === -direction * size);
			realized += (price - basis) * quantity - fee;
			quantity = 0;
			basis = 0;
			closed = true;
		}
	}
	check(
		quantity === positionQuantity &&
			matches(basis, averagePrice) &&
			matches(row.realizedPnl, realized),
	);
	if (closed) {
		const episode = row.realizedPnl - (previous?.realizedPnl ?? 0);
		for (const t of totals) {
			t.closed++;
			if (episode > 0) {
				t.wins++;
				t.gains += episode;
			} else t.losses -= episode;
		}
	}
}

function project(
	book: Account,
	stage: DashboardStage,
	batch: DashboardBatch,
): DashboardPortfolio {
	const { arm, decisions, omitted, closeAt } = stage;
	check(
		Array.isArray(decisions) &&
			decisions.length === products.length &&
			Array.isArray(omitted),
	);
	const filtered = new Set<string>();
	for (const o of omitted) {
		check(
			arm !== "A" &&
				o.arm === arm &&
				o.closeAt === closeAt &&
				o.strategyId === "breakout" &&
				o.side === "SELL" &&
				positive(o.quantity) &&
				products.some((p) => p === o.productId) &&
				!filtered.has(o.productId),
		);
		filtered.add(o.productId);
	}
	let capital = 0,
		realized = 0,
		unrealized = 0,
		open = 0,
		pending = 0,
		reservation = 0;
	const details = book.pockets.map((pocket, i): DashboardProduct => {
		const row: DashboardRow = decisions[i]!;
		const { productId, positionQuantity, averagePrice, dueAt } = row;
		check(productId === pocket.productId);
		const price = batch.prices[productId]!;
		const totals = [book.total, pocket.total];
		decision(row, pocket.last, closeAt, book, totals);
		if (filtered.has(productId)) {
			check(
				row.admission === "NO_ACTION" &&
					positionQuantity === 0 &&
					row.signals.some(
						(s) => s.strategyId === "breakout" && s.side === "SELL",
					),
			);
			for (const t of totals) {
				t.omitted++;
				t.strategies[0]!.omitted++;
			}
		}
		pocket.last = row;
		const latent = positionQuantity * (price - averagePrice);
		capital += row.equity;
		realized += row.realizedPnl;
		unrealized += latent;
		open += Number(positionQuantity !== 0);
		pending += Number(dueAt !== null);
		reservation += row.reservation;
		return {
			productId,
			price,
			positionQuantity,
			averagePrice,
			dueAt,
			...metrics(
				pocket.total,
				row.equity,
				row.realizedPnl,
				latent,
				Number(positionQuantity !== 0),
				Number(dueAt !== null),
				row.reservation,
			),
		};
	});
	return {
		arm,
		products: details,
		deltaVsA: 0,
		...metrics(
			book.total,
			capital,
			realized,
			unrealized,
			open,
			pending,
			reservation,
		),
	};
}

/** Validate the whole archive; freeze all display values at the selected prefix. */
export function resolvePaperAbcDashboard(
	input: DashboardInput,
): DashboardResult {
	try {
		const { manifest, batches, cursor, stopped = false } = input;
		check(
			manifestValid(manifest) &&
				Array.isArray(batches) &&
				batches.length <= manifest.count &&
				typeof stopped === "boolean",
		);
		if (!batches.length) return { status: "EMPTY" };
		check(Number.isInteger(cursor) && cursor >= 1 && cursor <= batches.length);
		const books = { A: account(), B: account(), C: account() };
		const curve: DashboardView["curve"] = [];
		const proposals: DashboardProposal[] = [];
		let view: DashboardView | undefined;
		const lagging = new Set<DashboardArm>();
		for (const [index, batch] of batches.entries()) {
			const { closeAt, marketHash, prices, stages } = batch;
			check(
				closeAt === firstClose + index * intervalMs &&
					hash(marketHash) &&
					Object.keys(prices).length === products.length &&
					products.every((p) => positive(prices[p])) &&
					Array.isArray(stages),
			);
			const seen = new Set<DashboardArm>();
			const portfolios = {} as DashboardView["arms"];
			for (const stage of stages) {
				const arm: DashboardArm = stage.arm;
				check(
					arms.includes(arm) &&
						!seen.has(arm) &&
						!lagging.has(arm) &&
						stage.runId === manifest.runId &&
						stage.configHash === manifest.configHashes[arm] &&
						stage.marketHash === marketHash &&
						stage.closeAt === closeAt,
				);
				seen.add(arm);
				if (stage.revision === index && index === batches.length - 1)
					lagging.add(arm);
				else check(stage.revision === index + 1);
				portfolios[arm] = project(books[arm], stage, batch);
				if (index < cursor)
					for (const { productId, quantity, strategyId, side } of stage.omitted)
						proposals.push({
							arm,
							closeAt,
							productId,
							quantity,
							strategyId,
							side,
						});
			}
			for (const arm of arms) if (!seen.has(arm)) lagging.add(arm);
			if (lagging.size || index >= cursor) continue;
			const { A, B, C } = portfolios;
			curve.push({ closeAt, A: A.capital, B: B.capital, C: C.capital });
			if (index + 1 === cursor) {
				B.deltaVsA = B.capital - A.capital;
				C.deltaVsA = C.capital - A.capital;
				view = {
					cursor,
					closeAt,
					stopped,
					arms: portfolios,
					curve,
					proposals,
					coincidentBC: curve.every((point) => point.B === point.C),
				};
			}
		}
		if (lagging.size) return { status: "UNSYNCHRONIZED" };
		check(view);
		return { status: "READY", view };
	} catch {
		return { status: "INVALID" };
	}
}
