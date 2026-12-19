import { describe, expect, it } from "vitest";
import {
	type AuditEvidence,
	comparePaperExecution,
	type ExecutionEvidence,
	summarizePaperDeployments,
} from "./paper-execution-audit.js";

const identity = {
	agent: "a",
	session: "s",
	productId: "XRP-USD",
	cycleId: "1",
};
const order = {
	clientOrderId: "x",
	productId: "XRP-USD",
	side: "BUY" as const,
	quantity: 2,
	limitPrice: 100,
	decisionClose: 10,
	intervalMs: 5,
	priorStop: null,
};
const candle = {
	productId: "XRP-USD",
	start: 10,
	intervalMs: 5,
	open: 101,
	low: 99,
	high: 103,
	close: 102,
};
const observed = {
	kind: "FILL" as const,
	clientOrderId: "x",
	quantity: 2,
	price: 100,
	fee: 0.02,
	executedAt: 15,
};
const check = (changes: Partial<ExecutionEvidence> = {}) =>
	comparePaperExecution({
		...identity,
		convention: "IMMEDIATE",
		type: "LIMIT",
		asOf: 15,
		order,
		candles: [candle],
		observed,
		makerFeeBps: 1,
		...changes,
	});
describe("P0.1", () => {
	it.each([
		["XRP-USD", "SELL", 0.78205, 0.78204],
		["XRP-USD", "BUY", 0.78043, 0.78062],
		["SOL-USD", "BUY", 58.174, 58.179],
	] as const)(
		"V1 non-contact %s %s",
		(productId, side, limitPrice, extreme) => {
			expect(
				check({
					productId,
					order: { ...order, side, productId, limitPrice },
					candles: [
						{
							...candle,
							productId,
							open: extreme,
							close: extreme,
							high: extreme,
							low: extreme,
						},
					],
				}),
			).toMatchObject({
				expected: "EXPIRE",
				contact: false,
				status: "MISMATCH",
			});
		},
	);
	it("V1 contact tardif, type inconnu et MARKET", () => {
		expect(check({ observed: { ...observed, executedAt: 11 } })).toMatchObject({
			contact: true,
			status: "MISMATCH",
			timing: "EARLY_CONFIRMATION",
		});
		expect(check({ type: null })).toMatchObject({
			status: "INCOMPLETE",
			reason: "UNKNOWN_TYPE",
		});
		expect(check({ type: "MARKET" }).status).toBe("OUT_OF_SCOPE");
	});
	it("V2 T+D−1, T+D, absence, ambiguïté et stop inconnu", () => {
		expect(check({ asOf: 14 })).toMatchObject({
			status: "PENDING",
			contact: null,
		});
		expect(check().status).toBe("MATCH");
		expect(
			check({
				candles: [{ ...candle, start: 15 }],
				observed: { ...observed, executedAt: 11 },
			}),
		).toMatchObject({
			reason: "MISSING_EXECUTION_CANDLE",
			timing: "EARLY_CONFIRMATION",
		});
		expect(check({ candles: [candle, candle] }).reason).toBe(
			"INVALID_EXECUTION_CANDLE",
		);
		const { priorStop: _, ...partial } = order;
		expect(check({ order: partial })).toMatchObject({
			contact: true,
			reason: "UNKNOWN_STOP",
		});
	});
	it.each(["LONG", "SHORT"] as const)("V2 priorité stop %s", (side) => {
		expect(
			check({
				order: {
					...order,
					side: side === "LONG" ? "SELL" : "BUY",
					priorStop: { side, stopLossPrice: side === "LONG" ? 99 : 103 },
				},
				observed: { kind: "CANCEL", clientOrderId: "x", executedAt: 15 },
			}),
		).toMatchObject({ expected: "CANCEL", status: "MATCH" });
	});
	it("V2 preuve discordante ou absente", () => {
		for (const diff of [
			{ quantity: 1 },
			{ price: 99 },
			{ fee: 1 },
			{ clientOrderId: "y" },
		])
			expect(check({ observed: { ...observed, ...diff } }).status).toBe(
				"MISMATCH",
			);
		expect(check({ observed: null }).status).toBe("INCOMPLETE");
		expect(check({ observed: { kind: "FILL" } }).status).toBe("INCOMPLETE");
		expect(check({ observed: { ...observed, executedAt: 16 } }).status).toBe(
			"INCOMPLETE",
		);
	});
});
const row = (
	at: number,
	delta: number,
	positionAfter: number,
	realizedPnl: number | null = null,
	productId = "XRP-USD",
) => ({
	...identity,
	productId,
	at,
	cycleId: String(at),
	configuration: "base",
	convention: "IMMEDIATE",
	fill: {
		clientOrderId: `o${at}`,
		executedAt: at,
		price: 100,
		quantity: Math.abs(delta),
		side: delta > 0 ? ("BUY" as const) : ("SELL" as const),
		positionAfter,
		fee: 0.1,
		realizedPnl,
	},
});
const version = (at: number, version = "A", productId = "XRP-USD") => ({
	...identity,
	productId,
	cycleId: String(at),
	worker: "dodash-paper-agent",
	version,
});
const bounds = {
	...identity,
	firstCycleId: "1",
	opening: { at: 0, equity: 100, unrealized: 2 },
	closing: { at: 5, equity: 111, unrealized: 0 },
	external: 10,
	internal: 1,
	history: "COMPLETE" as const,
};
const report = (
	cycles: AuditEvidence["cycles"],
	changes: Partial<AuditEvidence> = {},
) =>
	summarizePaperDeployments({
		cycles,
		versions: cycles.map((c) => version(c.at, "A", c.productId)),
		bounds: [],
		...changes,
	});
describe("P0.2", () => {
	it("V3/V5 version inconnue, bornes concurrentes ou couvrant le segment suivant", () => {
		const cycles = [row(1, -1, 0, 2), row(2, 1, 1)];
		const r = report(cycles, {
			versions: [version(1, "unknown"), version(2)],
			bounds: [bounds],
		});
		expect(r.coverage.attributed).toBe(1);
		expect(r.segments[0]).toMatchObject({
			version: "UNKNOWN_VERSION",
			status: "PARTIAL",
		});
		expect(
			report(cycles, { bounds: [bounds, bounds] }).segments[0]?.status,
		).toBe("PARTIAL");
	});
	it("V3 deux produits, retour de version sans SHA, héritage et doublon", () => {
		const first = row(1, 1, 1);
		const r = report(
			[first, first, row(1, 1, 1, null, "SOL"), row(2, 1, 2), row(3, -2, 0, 2)],
			{
				versions: [
					version(1),
					version(1, "A", "SOL"),
					version(2, "B"),
					version(3),
				],
			},
		);
		expect(r.coverage).toMatchObject({
			confirmed: 4,
			attributed: 4,
			attributedNotional: 500,
		});
		expect(r.segments.map((s) => s.version)).toEqual(["A", "A", "B", "A"]);
		expect(r.segments.at(-1)?.stats?.inherited.net).toBe(2);
	});
	it("V3 aucune propagation de version, Worker incorrect, conflit de version et de fill", () => {
		const first = row(1, 1, 1);
		const r = report([first, row(2, -1, 0, 1), row(3, 1, 1)], {
			versions: [
				version(1),
				{ ...version(2), worker: "dashboard" },
				version(3),
				version(3, "B"),
			],
		});
		expect(r.segments.map((s) => s.version)).toEqual([
			"A",
			"UNKNOWN_VERSION",
			"VERSION_CONFLICT",
		]);
		expect(r.coverage).toMatchObject({
			confirmed: 3,
			attributed: 1,
			attributedNotional: 100,
		});
		expect(report([first, row(1, 2, 2)]).segments[0]).toMatchObject({
			status: "CONFLICTING_FILL",
			stats: null,
		});
	});
	it("V4 ouverture, renfort, réduction partielle, inversion et short ; frais non redéduits", () => {
		const r = report([
			row(1, 2, 2),
			row(2, 1, 3),
			row(3, -1, 2, 4),
			row(4, -3, -1, -2),
			row(5, 1, 0, 0),
		]);
		expect(r.segments[0]?.stats).toMatchObject({
			confirmations: 5,
			fees: 0.5,
			homogeneous: {
				closes: 3,
				net: 2,
				mean: 2 / 3,
				profitFactor: 2,
				neutral: 1,
				winRate: 1 / 3,
			},
		});
	});
	it("V4 aucune clôture, aucune perte et origine inconnue", () => {
		expect(report([row(1, 1, 1)]).segments[0]?.stats?.all.reason).toBe(
			"NO_CLOSES",
		);
		expect(
			report([row(1, -1, 0, 2)]).segments[0]?.stats?.inherited,
		).toMatchObject({ reason: "NO_LOSSES", profitFactor: null, net: 2 });
	});
	it("V5 minuit, flux externes, reset, trou, historique borné et écart supérieur au centime", () => {
		const cycles = [row(1, -1, 0, 2)];
		const r = report(cycles, { bounds: [bounds] });
		expect(r.segments[0]).toMatchObject({
			status: "RECONCILED",
			change: 1,
			difference: 0,
		});
		expect(r).not.toHaveProperty("correctedPnl");
		for (const history of ["TRUNCATED", "GAP", "RESET"] as const)
			expect(
				report(cycles, { bounds: [{ ...bounds, history }] }).segments[0]
					?.status,
			).toBe("PARTIAL");
		expect(
			report(cycles, { bounds: [{ ...bounds, external: 10.02 }] }).segments[0]
				?.status,
		).toBe("UNRECONCILED");
	});
});

describe("P0.4b — PR5", () => {
	const convention = "NEXT_PRIMARY_CLOSE";
	const midnight = Date.UTC(2026, 11, 19);
	const start = midnight - order.intervalMs;
	const evidence = {
		convention,
		order: { ...order, decisionClose: start },
		candles: [{ ...candle, start }],
		asOf: midnight,
	};
	it.each([
		"STOP_REQUESTED",
		"KILL_SWITCH_ENGAGED",
		"PERMISSION_REVOKED",
	] as const)(
		"%s hors comparaison même avant échéance ou sans bougie",
		(reason) => {
			const cancellation = {
				kind: "CANCEL" as const,
				clientOrderId: "x",
				executedAt: midnight - 1,
				reason,
			};
			for (const asOf of [midnight - 1, midnight])
				expect(
					check({ ...evidence, asOf, candles: [], observed: cancellation }),
				).toEqual({
					status: "OUT_OF_SCOPE",
					reason,
					timing: null,
					expected: null,
					contact: null,
				});
			expect(
				check({ ...evidence, asOf: midnight - 2, observed: cancellation })
					.status,
			).toBe("PENDING");
		},
	);
	it("minuit UTC : attente, preuve absente puis confirmation tardive à heure effective", () => {
		expect(
			check({ ...evidence, asOf: midnight - 1, observed: null }).status,
		).toBe("PENDING");
		expect(check({ ...evidence, observed: null })).toMatchObject({
			status: "INCOMPLETE",
			reason: "MISSING_PROOF",
		});
		for (const executedAt of [midnight, midnight + 1])
			expect(
				check({
					...evidence,
					asOf: midnight + 1,
					observed: { ...observed, executedAt },
				}).status,
			).toBe(executedAt === midnight ? "MATCH" : "MISMATCH");
	});
	it("priorité du stop comparable et expiration sans commission", () => {
		const proof = { clientOrderId: "x", executedAt: midnight };
		expect(
			check({
				...evidence,
				order: {
					...evidence.order,
					priorStop: { side: "SHORT", stopLossPrice: 103 },
				},
				observed: { ...proof, kind: "CANCEL", reason: "PRIOR_STOP" },
			}),
		).toMatchObject({ status: "MATCH", contact: true, expected: "CANCEL" });
		expect(
			check({
				...evidence,
				candles: [{ ...candle, start, low: 101 }],
				observed: { ...proof, kind: "EXPIRE", reason: "LIMIT_NOT_CROSSED" },
			}),
		).toMatchObject({ status: "MATCH", contact: false, expected: "EXPIRE" });
		expect(
			report([{ ...row(start, 1, 1), convention, fill: null }]).segments[0]
				?.stats,
		).toMatchObject({ confirmations: 0, fees: 0, all: { net: 0 } });
	});
	const deferred = (
		parent: ReturnType<typeof row>,
		executedAt: number,
		revision: number,
	) => ({
		...parent,
		convention,
		fill: { ...parent.fill, executedAt, revision },
	});
	it("révision à heure égale, bornes effectives et attribution au parent", () => {
		const entry = deferred(row(2, 1, 1), midnight, 1);
		const exit = deferred(row(1, -1, 0, 2), midnight, 2);
		const marks = {
			...bounds,
			firstCycleId: "2",
			opening: { ...bounds.opening, at: midnight },
			closing: { ...bounds.closing, at: midnight },
		};
		expect(
			report([exit, entry], { bounds: [marks] }).segments[0],
		).toMatchObject({
			firstCycleId: "2",
			lastCycleId: "1",
			version: "A",
			status: "RECONCILED",
			stats: { homogeneous: { net: 2 } },
		});
		expect(entry.at).toBe(2);
		expect(
			report([entry, deferred(row(2, 1, 1), midnight, 3)]).coverage.conflicts,
		).toBe(1);
		expect(
			report([entry], {
				bounds: [
					{
						...marks,
						opening: bounds.opening,
						closing: { ...bounds.closing, at: midnight - 1 },
					},
				],
			}).segments[0]?.status,
		).toBe("PARTIAL");
	});
	it("heure effective avant révision, retour de version et bornes adjacentes", () => {
		const cycles = [
			deferred(row(1, 1, 1), midnight + 2, 1),
			deferred(row(2, 1, 1), midnight, 3),
			deferred(row(3, -1, 0, 2), midnight + 1, 2),
		];
		const marks = {
			...bounds,
			firstCycleId: "2",
			opening: { ...bounds.opening, at: midnight },
			closing: { ...bounds.closing, at: midnight + 1, equity: 109 },
		};
		const r = report(cycles, {
			versions: [version(1), version(2), version(3, "B")],
			bounds: [marks],
		});
		expect(r.segments.map((s) => s.version)).toEqual(["A", "B", "A"]);
		expect(r.segments[0]).toMatchObject({
			firstCycleId: "2",
			status: "RECONCILED",
		});
		expect(r.segments[1]?.stats?.inherited.net).toBe(2);
	});
});
