import { expect, it } from "vitest";
import { comparePaperReplayParity } from "./paper-replay-parity.js";
import type {
	ParityManifest,
	ParityRow,
	ParitySettlement,
	ParityTrace,
} from "./paper-replay-parity.types.js";

const D = 300000,
	T = 86400000 - D;
const manifest: ParityManifest = {
	scope: "PRODUCT",
	products: ["BTC"],
	firstClose: T,
	count: 2,
	intervalMs: D,
	initialCapital: 10000,
	datasetHash: "data",
	configHash: "config",
	convention: "NEXT_PRIMARY_CLOSE",
	portfolioRisk: { maxGrossExposure: 20000, maxDailyLoss: 1000 },
};
const idle: ParityRow = {
	productId: "BTC",
	closeAt: T + D,
	order: null,
	signals: [],
	admission: "NO_ACTION",
	rejection: null,
	settlements: [],
	reservation: 0,
	dueAt: null,
	cash: 10000,
	equity: 10000,
	averagePrice: 0,
	positionQuantity: 0,
	realizedPnl: 0,
	dailyPnl: 0,
	lastTradeAt: null,
	protection: null,
	grossExposure: null,
};
function pair(clientOrderId = "a"): [ParityRow, ParityRow] {
	return [
		{
			...idle,
			closeAt: T,
			admission: "APPROVED",
			order: {
				clientOrderId,
				type: "LIMIT",
				side: "BUY",
				quantity: 1,
				limitPrice: 100,
			},
			reservation: 100,
			dueAt: T + D,
		},
		{
			...idle,
			settlements: [
				{
					clientOrderId,
					parentClose: T,
					outcome: "EXPIRED",
					reason: "LIMIT_NOT_CROSSED",
					fee: null,
					referencePrice: null,
					price: null,
					executedAt: null,
					quantity: null,
					protection: null,
				},
			],
		},
	];
}
function compare(
	rows: ParityRow[],
	options: Partial<ParityTrace> = {},
	left = pair(),
	m = manifest,
) {
	const agent: ParityTrace = {
		manifest: m,
		rows: left,
		version: "1",
		orchestration: "INDEPENDENT",
	};
	return comparePaperReplayParity({
		manifest: m,
		agent,
		replay: { ...agent, version: "2", rows, ...options },
	});
}
it("V1/V2: expiration à minuit, identités techniques distinctes, ordre des lignes sans effet", () => {
	const r = compare(pair("b").reverse());
	expect(r.status).toBe("MATCH");
	expect(r.agent.expired).toBe(1);
	expect(r.agent.fees).toBe(0);
});
it("V1: refuse les empreintes, conventions, versions ou couvertures incompatibles", () => {
	for (const patch of [
		{ datasetHash: "x" },
		{ configHash: "x" },
		{ convention: "IMMEDIATE" as never },
		{ initialCapital: 10001 },
	])
		expect(
			compare(pair(), { manifest: { ...manifest, ...patch } }).issues.INPUT,
		).toBe(1);
	expect(compare(pair(), { version: " " }).status).toBe("INCOMPLETE");
	const [a, b] = pair();
	for (const rows of [
		[],
		[a],
		[a, b, b],
		[a, { ...b, cash: NaN }],
		[a, { ...b, closeAt: T + D + 1 }],
		[a, { ...b, settlements: [] }],
		[a, pair("x")[1]],
	])
		expect(compare(rows).status).toBe("INCOMPLETE");
});
it("V2: limite terminale sans bougie suivante, pas de liquidation", () => {
	const [a, b] = pair();
	const end = { ...a, closeAt: b.closeAt, dueAt: T + 2 * D };
	const rows: [ParityRow, ParityRow] = [{ ...idle, closeAt: T }, end];
	const r = compare(rows, {}, rows);
	expect(r.status).toBe("MATCH");
	expect(r.agent.filled).toBe(0);
	expect(compare([rows[0], { ...end, dueAt: null }], {}, rows).status).toBe(
		"INCOMPLETE",
	);
});
it("V3: seuils absolus inclus, dérive transitoire malgré PnL final identique", () => {
	const [a, b] = pair();
	expect(
		compare([{ ...a, positionQuantity: 1e-9, dailyPnl: 1e-8 }, b]).status,
	).toBe("MATCH");
	const r = compare([
		b,
		{ ...a, positionQuantity: 1.01e-9, dailyPnl: -1.01e-8 },
	]);
	expect(r.status).toBe("DIVERGENT");
	expect(r.agent.pnl).toBe(r.replay.pnl);
	expect(r.counts.BOOK).toBe(1);
	expect(r.first?.closeAt).toBe(T);
});
it("V3: MARKET, prix, frais et horloge indépendants sans déplacer le règlement", () => {
	const [a] = pair();
	const s: ParitySettlement = {
		clientOrderId: "a",
		outcome: "FILLED",
		reason: null,
		quantity: 1,
		price: 100.02,
		referencePrice: 100,
		fee: 0.06,
		parentClose: T,
		executedAt: T + 1,
		protection: null,
	};
	const buy = {
		...a,
		order: { ...a.order!, type: "MARKET" as const, limitPrice: null },
		reservation: 0,
		dueAt: null,
		settlements: [s],
	};
	const left: [ParityRow, ParityRow] = [buy, idle];
	const mirror = {
		...manifest,
		market: { agent: "PAPER_WAKE", replay: "PAPER_WAKE", wakeOffsetMs: 1 },
	} as const;
	expect(compare(left, {}, left, mirror).status).toBe("MATCH");
	const anchored = {
		...mirror,
		passiveAnchor: { agent: "SETTLEMENT_CLOSE", replay: "SETTLEMENT_CLOSE" },
	} as const;
	expect(compare(left, {}, left, anchored).status).toBe("MATCH");
	const dailyRisk = {
		agent: "PREVIOUS_MARK",
		replay: "PREVIOUS_MARK",
	} as const;
	const daily = { ...anchored, dailyRisk };
	const opening = {
		openingEquity: 10000,
		previousCash: 10000,
		previousQuantity: 0,
		previousMark: null,
		beforeRiskPnl: 0,
		publishedPnl: 0,
	};
	const journal = [
		{ ...buy, dailyOpening: opening },
		{
			...idle,
			dailyOpening: {
				...opening,
				previousMark: { price: 100, candleClosedAt: T },
			},
		},
	];
	expect(compare(journal, {}, left, daily).status).toBe("MATCH");
	const priorStop = { agent: "STOP_FIRST", replay: "STOP_FIRST" } as const;
	const stop = { ...daily, priorStop };
	expect(compare(journal, {}, left, stop).status).toBe("MATCH");
	expect(compare(journal, { manifest: daily }, left, stop).issues.INPUT).toBe(
		1,
	);
	expect(compare(left, {}, left, { ...anchored, priorStop }).status).toBe(
		"INCOMPLETE",
	);
	const parasite = {
		strategyId: "test",
		side: "HOLD",
		confidence: 0,
		suggestedSize: 0,
		reasonCode: "TEST",
	} as const;
	expect(
		compare(
			journal.map((r) => ({ ...r, signals: [parasite] })),
			{},
			left,
			stop,
		).counts.SIGNAL,
	).toBe(2);
	expect(compare(left, {}, left, daily).status).toBe("INCOMPLETE");
	expect(
		compare(journal, {}, left, {
			...daily,
			dailyRisk: { ...dailyRisk, replay: "CURRENT_CLOSE" },
		}).status,
	).toBe("INCOMPLETE");
	expect(compare(left, { manifest: anchored }, left, daily).issues.INPUT).toBe(
		1,
	);
	expect(compare(left, {}, left, { ...mirror, dailyRisk }).status).toBe(
		"INCOMPLETE",
	);
	expect(compare(left, { manifest: mirror }, left, anchored).status).toBe(
		"INCOMPLETE",
	);
	expect(
		compare(left, {}, left, {
			...anchored,
			market: { ...mirror.market, replay: "NEXT_OPEN" },
		}).status,
	).toBe("INCOMPLETE");
	expect(compare(left, { manifest }, left, mirror).status).toBe("INCOMPLETE");
	expect(
		compare(left, {}, left, {
			...mirror,
			market: { ...mirror.market, replay: "NEXT_OPEN" },
		}).issues.INPUT,
	).toBe(1);
	expect(
		compare(
			[{ ...buy, settlements: [{ ...s, executedAt: T }] }, idle],
			{},
			left,
			mirror,
		).issues.INPUT,
	).toBe(1);
	const final = { ...buy, closeAt: T + D, settlements: [] };
	expect(
		compare([{ ...idle, closeAt: T }, final], {}, left, mirror).issues.COVERAGE,
	).toBeTruthy();
	const r = compare(
		[
			{
				...buy,
				settlements: [
					{ ...s, price: 101, referencePrice: 101, fee: 0.061, executedAt: T },
				],
			},
			idle,
		],
		{},
		left,
	);
	expect(r.counts).toMatchObject({
		MARKET_REFERENCE: 1,
		EXECUTION_TIME: 1,
		SETTLEMENT: 1,
		COST: 1,
	});
	expect(r.agent.marketFills).toBe(1);
	expect(
		compare(
			[
				{ ...buy, settlements: [] },
				{ ...idle, settlements: [{ ...s, executedAt: T }] },
			],
			{},
			left,
		).counts.SETTLEMENT,
	).toBe(2);
});
it("V4: première divergence stable, refus motivé, pas de parité par somme de poches", () => {
	const [a, b] = pair();
	const rejected = {
		...a,
		admission: "REJECTED" as const,
		rejection: "MAX_GROSS_EXPOSURE",
		dueAt: null,
		reservation: 0,
	};
	const r = compare([idle, rejected]);
	expect(r.first).toMatchObject({
		phase: "ADMISSION",
		code: "RISK",
		closeAt: T,
	});
	expect(r.counts).toMatchObject({ RISK: 1, RESERVATION: 1, SETTLEMENT: 1 });
	expect(compare([rejected]).first).toEqual(r.first);
	for (const orchestration of ["SHARED_CASH", "INDEPENDENT"] as const)
		expect(
			compare([a, b], { orchestration }, pair(), {
				...manifest,
				scope: "PORTFOLIO",
			}).issues.UNSUPPORTED_PORTFOLIO,
		).toBeTruthy();
});
it("V5: deux traces sans ordre ne démontrent rien", () => {
	const rows: [ParityRow, ParityRow] = [{ ...idle, closeAt: T }, idle];
	expect(compare(rows, {}, rows).status).toBe("INCOMPLETE");
});
