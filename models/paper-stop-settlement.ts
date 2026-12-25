import type { StopInterlockExit as Exit } from "./paper-stop-interlock.types.js";
import type {
	StopSettlementBalance as Balance,
	StopSettlementEvent as Event,
	StopSettlementFill as Fill,
	StopSettlementId as Id,
	StopSettlementState as State,
	StopSettlementTotals as Totals,
} from "./paper-stop-settlement.types.js";

// Les deux livres P2.1p ont la même projection économique. Leurs octets restent vérifiés par la coquille.
export const STOP_SETTLEMENT_HASH = Object.freeze({
	15: "5e1c0e289fa2aed03e2be2cb4c00a9b36e092103170ae16b5a1a87f1de751af3",
	16: "8d2e79a0e59b45dc13725b8aa0fbceb0bc3d3767a4bb9ed15b868c3371676c2f",
});
const enteredAt = 1798028100000,
	slotAt = 1798028400000;
const flat = {
	positionQuantity: 0,
	averagePrice: 0,
	enteredAt: null,
	stop: null,
	openingEquity: 10000,
	exposure: 0,
};
const long = {
	cash: 9272.621938966304,
	enteredAt,
	realizedPnl: 0,
	fees: 0.07273053305006463,
	lastTradeAt: enteredAt,
	openingEquity: 10000,
	equity: 9999.92726946695,
	dailyPnl: -0.0727305330492527,
	exposure: 727.3053305006463,
};
const eth = {
	...long,
	productId: "ETH-USD",
	positionQuantity: 0.30463050492173666,
	averagePrice: 2387.73875,
	stop: 2369.5250955847077,
	mark: 2387.5,
};
const xrp = {
	...long,
	productId: "XRP-USD",
	positionQuantity: 311.94163703985834,
	averagePrice: 2.331776123046875,
	stop: 2.313989351156941,
	mark: 2.33154296875,
};
const reference: readonly Balance[] = [
	{
		...flat,
		productId: "BTC-USD",
		cash: 10000,
		mark: 80000,
		realizedPnl: 0,
		fees: 0,
		lastTradeAt: null,
		equity: 10000,
		dailyPnl: 0,
	},
	eth,
	{
		...flat,
		productId: "SOL-USD",
		cash: 9994.135986128127,
		mark: 163.28125,
		realizedPnl: -5.8640138718725,
		fees: 0.5992514572960584,
		lastTradeAt: 1798027500030,
		equity: 9994.135986128127,
		dailyPnl: -5.864013871872885,
	},
	xrp,
];
function contact(p: typeof eth, delay: number, vwap: number): Exit {
	return {
		productId: p.productId,
		side: "LONG",
		quantity: p.positionQuantity,
		enteredAt,
		stop: p.stop,
		revision: 15,
		generation: 1,
		slotAt,
		bookAt: slotAt + 5,
		receivedAt: slotAt + delay,
		vwap,
	};
}
const saleEth = contact(eth, 30, 2369),
	saleXrp = contact(xrp, 40, 2.313);
const branches: Record<Id, readonly Exit[]> = {
	control: [],
	eth: [saleEth],
	xrp: [saleXrp],
	both: [saleEth, saleXrp],
	shallow: [saleXrp],
};
const money = new Set([
	"cash",
	"equity",
	"realizedPnl",
	"fee",
	"fees",
	"dailyPnl",
	"exposure",
]);
// Tous les témoins sont plats : ne tolérer un écart que sur les montants calculés.
function matches(actual: unknown, expected: object, calculated = false) {
	if (!actual || typeof actual !== "object" || Array.isArray(actual))
		return false;
	const keys = Object.keys(expected);
	return (
		Reflect.ownKeys(actual).length === keys.length &&
		keys.every((key) => {
			if (!Object.hasOwn(actual, key)) return false;
			const value = Reflect.get(actual, key),
				target = Reflect.get(expected, key);
			return calculated && money.has(key)
				? typeof value === "number" &&
						Number.isFinite(value) &&
						Math.abs(value - target) <= 1e-9
				: Object.is(value, target);
		})
	);
}
// L'ordre des ventes est libre ; l'ordre de sommation des poches est fixe.
function ordered<T extends { productId: string }>(
	input: readonly T[],
	expected: readonly T[],
	calculated: (p: T) => boolean = () => false,
): readonly T[] | null {
	if (!Array.isArray(input) || input.length !== expected.length) return null;
	const rows: T[] = [];
	for (const target of expected) {
		const row = input.find((p) => p?.productId === target.productId);
		if (!matches(row, target, calculated(target))) return null;
		rows.push(Object.freeze({ ...row }));
	}
	return Object.freeze(rows);
}
export function initialStopSettlement(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		id: null,
		hash15: null,
		hash16: null,
		source: Object.freeze([]),
		exits: Object.freeze([]),
		balances: Object.freeze([]),
		fills: Object.freeze([]),
		totals: null,
		risk: null,
	});
}
function fail(s: State, code: State["code"]): State {
	return Object.freeze({ ...s, status: "failed", code });
}
function prepare(s: State, e: Extract<Event, { type: "PREPARE" }>): State {
	const { id, hash15, hash16 } = e;
	if (
		typeof id !== "string" ||
		!Object.hasOwn(branches, id) ||
		hash15 !== STOP_SETTLEMENT_HASH[15] ||
		hash16 !== STOP_SETTLEMENT_HASH[16]
	)
		return fail(s, "INVALID_SOURCE");
	const source = ordered(e.source, reference);
	if (!source) return fail(s, "INVALID_SOURCE");
	const exits = ordered(e.exits, branches[id]);
	if (!exits) return fail(s, "INVALID_EXIT");
	return Object.freeze({
		...s,
		status: "prepared",
		code: "PREPARED",
		id,
		hash15,
		hash16,
		source,
		exits,
	});
}
function fill(exit: Exit): Fill {
	const { productId, quantity, vwap: price, receivedAt: executedAt } = exit;
	return {
		productId,
		side: "SELL",
		quantity,
		price,
		executedAt,
		fee: quantity * price * 0.0006,
	};
}
function close(p: Balance, f: Fill): Balance {
	const cash = p.cash + f.quantity * f.price - f.fee;
	return {
		...p,
		cash,
		equity: cash,
		dailyPnl: cash - p.openingEquity,
		realizedPnl:
			p.realizedPnl + (f.price - p.averagePrice) * f.quantity - f.fee,
		fees: p.fees + f.fee,
		lastTradeAt: f.executedAt,
		enteredAt: null,
		stop: null,
		positionQuantity: 0,
		averagePrice: 0,
		exposure: 0,
	};
}
function aggregate(rows: readonly Balance[]): Totals {
	const sum = (key: keyof Totals) => rows.reduce((n, p) => n + p[key], 0);
	return Object.freeze({
		cash: sum("cash"),
		equity: sum("equity"),
		realizedPnl: sum("realizedPnl"),
		fees: sum("fees"),
		dailyPnl: sum("dailyPnl"),
		exposure: sum("exposure"),
	});
}
function settle(s: State, e: Extract<Event, { type: "SETTLE" }>): State {
	const expected = s.exits.map(fill);
	const fills = ordered(e.fills, expected, () => true);
	if (!fills) return fail(s, "INVALID_FILL");
	const sale = (p: Balance) =>
		expected.find((f) => f.productId === p.productId);
	const targets = s.source.map((p) => {
		const f = sale(p);
		return f ? close(p, f) : p;
	});
	const balances = ordered(e.balances, targets, (p) => !!sale(p));
	if (
		!balances ||
		balances.some(
			(p) => p.exposure < 0 || (!p.positionQuantity && p.exposure !== 0),
		)
	)
		return fail(s, "INVALID_BALANCE");
	return Object.freeze({
		...s,
		status: "settled",
		code: "SETTLED",
		fills,
		balances,
		totals: aggregate(balances),
	});
}
export function resolveStopSettlement(s: State, event: Event): State {
	if (s.status === "ended" || s.status === "failed" || s.status === "halted")
		return s;
	if (event.type === "FAIL") return fail(s, "FAIL");
	if (event.type === "HALT")
		return Object.freeze({ ...s, status: "halted", code: "HALTED" });
	if (s.status === "idle" && event.type === "PREPARE") return prepare(s, event);
	// À la relecture, une projection partielle ne peut pas suffire à publier les soldes.
	const { id, hash15, hash16, source, exits } = s;
	if (!id || !hash15 || !hash16) return fail(s, "INVALID_SEQUENCE");
	const prepared = prepare(initialStopSettlement(), {
		type: "PREPARE",
		id,
		hash15,
		hash16,
		source,
		exits,
	});
	if (prepared.status !== "prepared") return fail(s, prepared.code);
	if (s.status === "prepared" && event.type === "SETTLE")
		return settle(prepared, event);
	if (s.status === "settled" && event.type === "CHECK_RISK" && s.totals) {
		const checked = settle(prepared, {
			type: "SETTLE",
			balances: s.balances,
			fills: s.fills,
		});
		if (!checked.totals || !matches(s.totals, checked.totals))
			return fail(s, "INVALID_BALANCE");
		const shallow = id === "shallow";
		const { exposure, dailyPnl } = checked.totals;
		if (
			!matches(
				event.risk,
				{ exposure, dailyPnl, under: !shallow, over: false, loss: false },
				true,
			)
		)
			return fail(s, "INVALID_RISK");
		const risk = Object.freeze({ ...event.risk });
		return shallow
			? Object.freeze({
					...checked,
					status: "halted",
					code: "INSUFFICIENT_DEPTH",
					risk,
				})
			: Object.freeze({ ...checked, status: "ended", code: "ENDED", risk });
	}
	return fail(s, "INVALID_SEQUENCE");
}
