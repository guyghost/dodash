import type { OrderIntent } from "@dodash/domain";
import {
	type PaperCycleEvidence,
	projectPaperAuditExport,
	summarizePaperDeployments,
} from "@dodash/models";
import { describe, expect, it, vi } from "vitest";
import {
	parseAgentConfiguration,
	parseMultiProductAgentConfiguration,
} from "../src/configuration.js";
import {
	PaperEvidenceStore,
	paperAuthor,
	paperConfigurationDigest,
} from "../src/paper-cycle-evidence.js";
import {
	reconcilePaperOrder,
	submitPaperOrder,
} from "../src/paper-order-store.js";
import { INITIAL_AGENT_STATE } from "../src/state.js";
import { TradingAgent } from "../src/trading-agent.js";
import type { CycleArtifacts } from "../src/types.js";
import { createSqliteStorage } from "./sqlite-storage.js";

vi.mock("agents", () => ({ Agent: class {} }));
const version = "b24b61a5-7d65-44fa-beb3-0cdf46d3fc68";
const env = { CF_VERSION_METADATA: { id: version }, BUILD_SHA: "abcdef1234" };
const configuration = () => {
	const result = parseAgentConfiguration({
		productId: "BTC-USD",
		timeframe: "FIVE_MINUTE",
		broker: { feeBps: 6, makerFeeBps: 1, slippageBps: 2 },
	});
	if (!result.ok) throw Error(result.error.code);
	return result.value;
};
const config = configuration();
const order: OrderIntent = {
	clientOrderId: "id",
	productId: config.productId,
	decisionId: "d",
	strategyIds: config.strategyIds,
	type: "LIMIT",
	side: "BUY",
	quantity: 1,
	limitPrice: 100,
};
const a: CycleArtifacts = {
	cycleId: "c",
	triggeredAt: 300001,
	order,
	market: {
		source: "hyperliquid",
		cached: false,
		timeframe: "FIVE_MINUTE",
		productId: config.productId,
		candles: [
			{ start: 0, open: 100, low: 99, high: 101, close: 100, volume: 1 },
		],
	},
};
const portfolio = { cash: 10000, positionQuantity: 0, averagePrice: 0 };
function setup() {
	const { sql, db, storage } = createSqliteStorage();
	const agent = Object.assign(Object.create(TradingAgent.prototype), {
		name: "paper-agent",
		env,
		sql,
		paperSql: sql,
		ctx: { storage },
		state: { ...INITIAL_AGENT_STATE, portfolio, configuration: config },
	}) as {
		ensureTradingPersistenceSchema(): void;
		checkpoint(artifacts: CycleArtifacts): Promise<{ ok: boolean }>;
		persistOrderIntent(id: string, o: OrderIntent): Promise<{ ok: boolean }>;
		persistCycle(
			artifacts: CycleArtifacts,
			machine: { value: string; context: { outcome: string; lastError: null } },
		): Promise<{ ok: boolean }>;
		listRecentCycles(): unknown;
		getAgentState(): unknown;
		getPnlHistory(): unknown;
	};
	agent.ensureTradingPersistenceSchema();
	agent.ensureTradingPersistenceSchema();
	const store = new PaperEvidenceStore(sql, "paper-agent", env);
	const read = (id = "c"): PaperCycleEvidence | null => {
		const row = sql<{
			evidence_json: string;
		}>`SELECT evidence_json FROM dodash_paper_evidence WHERE cycle_id=${id}`[0];
		return row ? JSON.parse(row.evidence_json) : null;
	};
	const submit = (evidence = store) =>
		submitPaperOrder(sql, order, 100, portfolio, a, config, undefined, {
			transactionSync: storage.transactionSync,
			evidence,
		});
	return { sql, db, storage, agent, store, read, submit };
}

describe("Preuves paper en SQLite", () => {
	it("C1 UUID absent/invalide, SHA seul, empreinte stable et sensible aux coûts", () => {
		expect(paperAuthor({ BUILD_SHA: "deadbeef" }).version).toBeNull();
		expect(
			paperAuthor({ CF_VERSION_METADATA: { id: "bad" }, BUILD_SHA: "invalid" }),
		).toEqual({ version: null, sha: null });
		expect(paperAuthor(env).version).toBe(version);
		const digest = paperConfigurationDigest(config);
		expect(digest).toMatch(/^[a-f0-9]{64}$/);
		expect(
			paperConfigurationDigest({
				...config,
				broker: { slippageBps: 2, makerFeeBps: 1, feeBps: 6 },
			}),
		).toBe(digest);
		expect(
			paperConfigurationDigest({
				...config,
				broker: { ...config.broker, feeBps: 7 },
			}),
		).not.toBe(digest);
	});
	it("C2 mono/multi, deux produits, redémarrage, rotation, ancienne ligne et purge", async () => {
		const { agent, sql, store, read } = setup();
		expect((await agent.checkpoint(a)).ok).toBe(true);
		expect(read()?.origin).toMatchObject({
			productId: "BTC-USD",
			history: "TRUNCATED",
		});
		const session = read()?.origin.session;
		const resumed = new PaperEvidenceStore(sql, "paper-agent", env);
		resumed.ensureSchema();
		resumed.checkpoint({ ...a, cycleId: "again" }, config, 0);
		expect(read("again")?.origin.session).toBe(session);
		resumed.rotateSession();
		const multi = parseMultiProductAgentConfiguration({
			products: [{ productId: "BTC-USD" }, { productId: "ETH-USD" }],
			portfolioRisk: { maxGrossExposure: 20000, maxDailyLoss: 1000 },
		});
		if (!multi.ok) throw Error(multi.error.code);
		for (const product of multi.value.products)
			resumed.checkpoint(
				{ cycleId: product.productId, triggeredAt: 1 },
				multi.value,
				0,
				product.productId,
			);
		expect(read("BTC-USD")?.origin.session).not.toBe(session);
		expect(read("ETH-USD")?.origin).toMatchObject({
			productId: "ETH-USD",
			session: read("BTC-USD")?.origin.session,
			history: "RESET",
		});
		sql`DELETE FROM dodash_paper_evidence WHERE cycle_id='c'`;
		store.checkpoint(a, config, 0);
		expect(read()).toBeNull();
		store.prune("again");
		expect(read("again")).toBeNull();
		expect(
			sql`SELECT pruned FROM dodash_paper_sessions WHERE session_id=${session ?? ""}`,
		).toEqual([{ pruned: 1 }]);
	});
	it("C3/C4 NO_ACTION : la purge retire seulement les preuves des cycles terminés supprimés", async () => {
		const { agent, read, db, sql } = setup();
		const noAction: CycleArtifacts = {
			cycleId: "old",
			triggeredAt: 1,
			allocation: {
				decisionId: "no",
				outcome: "NO_ACTION",
				orders: [],
				netQuantities: {},
			},
		};
		const machine = {
			value: "persisting",
			context: { outcome: "NO_ACTION", lastError: null },
		};
		expect(await agent.persistCycle(noAction, machine)).toMatchObject({
			ok: true,
		});
		expect(read("old")).toMatchObject({
			state: "sealed",
			completion: { outcome: "NO_ACTION" },
		});
		db.exec(`WITH RECURSIVE seq(n) AS (VALUES(2) UNION ALL SELECT n+1 FROM seq WHERE n<402)
 INSERT INTO dodash_cycles(cycle_id,triggered_at,completed_at,phase,outcome,artifacts_json,updated_at)
 SELECT 'legacy-'||n,n,n,'persisting','NO_ACTION','{}',n FROM seq`);
		expect(
			await agent.persistCycle(
				{ ...noAction, cycleId: "new", triggeredAt: 403 },
				machine,
			),
		).toMatchObject({ ok: true });
		expect(read("old")).toBeNull();
		expect(read("new")?.state).toBe("sealed");
		expect(sql`SELECT pruned FROM dodash_paper_sessions`).toEqual([
			{ pruned: 1 },
		]);
	});
	it("C3 protection de décision conservée, absence non prouvée, MARKET et P7 séparés", () => {
		const { store, read } = setup();
		const protection = {
			side: "LONG" as const,
			stopLossPrice: 90,
			takeProfitPrice: 120,
			enteredAt: 2,
			averagePrice: 100,
			extremePrice: 101,
		};
		const exit = { ...a, order: { ...order, side: "SELL" as const } };
		store.checkpoint({ ...exit, paperProtection: protection }, config, 1);
		store.checkpoint(
			{
				...exit,
				paperProtection: null,
				execution: { exchangeOrderId: "e", fill: null },
			},
			config,
			0,
		);
		expect(read()?.decision?.priorStop).toEqual({
			side: "LONG",
			stopLossPrice: 90,
		});
		store.checkpoint({ ...exit, cycleId: "unknown" }, config, 1);
		expect(read("unknown")?.decision).not.toHaveProperty("priorStop");
		const p7 = {
			...config,
			timeframe: "ONE_DAY" as const,
			strategyIds: ["target-exposure" as const],
		};
		store.checkpoint(
			{
				...a,
				cycleId: "p7",
				order: { ...order, type: "MARKET", limitPrice: null },
			},
			p7,
			0,
		);
		expect(read("p7")?.decision).toMatchObject({
			order: { type: "MARKET" },
			intervalMs: 86400000,
		});
		expect(read("p7")?.origin.configuration).not.toBe(
			read()?.origin.configuration,
		);
	});
	it("C3/C4/C5 confirmation atomique, panne de preuve, reprise sans double débit ni fuite publique", async () => {
		const { agent, db, sql, storage, submit, read } = setup();
		expect((await agent.checkpoint(a)).ok).toBe(true);
		expect((await agent.persistOrderIntent("c", order)).ok).toBe(true);
		expect(read()?.decision).toMatchObject({
			decisionClose: 300000,
			priorStop: null,
			positionBefore: 0,
		});
		db.exec(
			`CREATE TRIGGER fault BEFORE UPDATE ON dodash_paper_evidence BEGIN SELECT RAISE(ABORT,'fault'); END`,
		);
		expect((await submit()).status).toBe("UNKNOWN");
		expect(sql`SELECT status,execution_json FROM dodash_orders`).toEqual([
			{ status: "INTENT_PERSISTED", execution_json: null },
		]);
		expect(read()?.state).toBe("recording");
		db.exec("DROP TRIGGER fault");
		const confirmed = await submit();
		if (confirmed.status !== "CONFIRMED") throw Error(confirmed.status);
		expect(read()?.state).toBe("executed");
		const resumed = new PaperEvidenceStore(sql, "paper-agent", {});
		const reconciled = await reconcilePaperOrder(sql, order, a);
		expect(reconciled).toMatchObject({ ok: true, value: confirmed });
		expect(await submit(resumed)).toEqual(confirmed);
		expect(() =>
			storage.transactionSync(() => {
				resumed.complete("c", "ORDER_CONFIRMED", 310000);
				throw Error("fault");
			}),
		).toThrow("fault");
		expect(read()?.state).toBe("executed");
		resumed.complete("c", "ORDER_CONFIRMED", 310001);
		expect(read()?.fill).toMatchObject({
			executedAt: a.triggeredAt,
			author: { version },
			positionAfter: 1,
		});
		expect(read()?.completion?.author.version).toBeNull();
		expect(sql`SELECT artifacts_json FROM dodash_cycles`).toEqual([
			{ artifacts_json: JSON.stringify(a) },
		]);
		expect(sql`SELECT intent_json,execution_json FROM dodash_orders`).toEqual([
			{
				intent_json: JSON.stringify(order),
				execution_json: JSON.stringify(confirmed),
			},
		]);
		const output = projectPaperAuditExport(
			[{ cycleId: "c", pruned: false, candles: [], evidence: read() }],
			400000,
		);
		expect(summarizePaperDeployments(output).coverage).toMatchObject({
			confirmed: 1,
			attributed: 1,
		});
		for (const view of [
			agent.listRecentCycles(),
			agent.getPnlHistory(),
			agent.getAgentState(),
		])
			expect(JSON.stringify(view)).not.toContain(version);
	});
});

it("PR5 SQLite : admission et règlement atomiques, reprise sous une autre version sans fuite", () => {
	const { store, sql, storage, read, agent } = setup();
	const deferred = {
		...config,
		passiveExecution: "NEXT_PRIMARY_CLOSE" as const,
	};
	expect(
		paperConfigurationDigest({ ...config, passiveExecution: "IMMEDIATE" }),
	).toBe(paperConfigurationDigest(config));
	expect(paperConfigurationDigest(deferred)).not.toBe(
		paperConfigurationDigest(config),
	);
	const session = store.sessionId();
	store.checkpoint(a, deferred, 0);
	expect(read()?.origin).toMatchObject({
		session,
		convention: "NEXT_PRIMARY_CLOSE",
	});
	const admission = {
		session,
		cycleId: "c",
		decisionId: "d",
		order: {
			...order,
			limitPrice: 100,
			priorStop: null,
			decisionClose: 300000,
			intervalMs: 300000,
		},
		portfolio,
		mark: 100,
		makerFeeBps: 1,
		feeBps: 6,
		slippageBps: 2,
		approved: true,
		canTrade: true,
		availableExposure: 1000,
		pending: false,
		allowShort: false,
	};
	expect(() =>
		storage.transactionSync(() => {
			store.acceptLimit("c", admission, 300002);
			throw Error("fault");
		}),
	).toThrow("fault");
	expect(read()?.state).toBe("recording");
	store.acceptLimit("c", admission, 300002);
	store.complete("c", "ORDER_PENDING", 300003);
	const pending = read();
	expect(pending?.state).toBe("pending");
	expect(pending?.completion).toBeUndefined();
	const other = "a24b61a5-7d65-44fa-beb3-0cdf46d3fc68";
	const resumed = new PaperEvidenceStore(sql, "paper-agent", {
		CF_VERSION_METADATA: { id: other },
	});
	expect(resumed.sessionId()).toBe(session);
	resumed.acceptLimit("c", admission, 300002);
	expect(() =>
		storage.transactionSync(() => {
			sql`UPDATE dodash_paper_sessions SET pruned=1`;
			resumed.acceptLimit("c", { ...admission, session: "other" }, 300002);
		}),
	).toThrow("PERSISTENCE_FAILURE");
	expect(sql`SELECT pruned FROM dodash_paper_sessions`).toEqual([
		{ pruned: 0 },
	]);
	expect(read()).toEqual(pending);
	const settlement = {
		outcome: "ORDER_CONFIRMED" as const,
		reason: null,
		candle: {
			start: 300000,
			intervalMs: 300000,
			productId: order.productId,
			observationId: "probe",
			low: 99,
			high: 101,
			open: 100,
			close: 100,
			volume: 1,
		},
		effectiveAt: 600000,
		completedAt: 602000,
		revision: 1,
		submission: {
			status: "CONFIRMED" as const,
			exchangeOrderId: "paper:id",
			portfolio: { cash: 9899.99, positionQuantity: 1, averagePrice: 100.01 },
			fill: {
				clientOrderId: "id",
				exchangeOrderId: "paper:id",
				fillId: "paper:id:600000",
				price: 100,
				quantity: 1,
				fee: 0.01,
				executedAt: 600000,
			},
		},
	};
	expect(() =>
		storage.transactionSync(() => {
			resumed.settleLimit("c", settlement);
			throw Error("fault");
		}),
	).toThrow("fault");
	expect(read()).toEqual(pending);
	resumed.settleLimit("c", settlement);
	const sealed = read();
	expect(sealed).toMatchObject({
		state: "sealed",
		decision: { author: { version } },
		settlement: { author: { version: other }, revision: 1 },
		completion: { completedAt: 602000 },
		fill: { executedAt: 600000, author: { version: other } },
	});
	store.settleLimit("c", settlement);
	expect(() =>
		storage.transactionSync(() => {
			sql`UPDATE dodash_paper_sessions SET pruned=1`;
			store.settleLimit("c", { ...settlement, revision: 2 });
		}),
	).toThrow("PERSISTENCE_FAILURE");
	expect(sql`SELECT pruned FROM dodash_paper_sessions`).toEqual([
		{ pruned: 0 },
	]);
	expect(read()).toEqual(sealed);
	const output = projectPaperAuditExport(
		[{ cycleId: "c", pruned: false, candles: [], evidence: sealed }],
		602000,
	);
	expect(output.diagnostics.map((d) => d.code)).toContain("VERSION_CONFLICT");
	for (const view of [
		agent.listRecentCycles(),
		agent.getPnlHistory(),
		agent.getAgentState(),
	])
		expect(JSON.stringify(view)).not.toContain(other);
});
