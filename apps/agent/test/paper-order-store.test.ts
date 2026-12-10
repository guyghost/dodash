import { DatabaseSync } from "node:sqlite";
import {
	createProductId,
	type OrderIntent,
	type ProductId,
} from "@dodash/domain";
import type { PaperPortfolio } from "@dodash/paper-execution";
import { afterEach, describe, expect, it } from "vitest";
import {
	type AgentConfiguration,
	parseAgentConfiguration,
} from "../src/configuration.js";
import {
	orderProductsLeaderFirst,
	paperRejectionError,
	reconcilePaperOrder,
	type SqlExecutor,
	submitPaperOrder,
} from "../src/paper-order-store.js";
import type { OrderSubmission } from "../src/types.js";

const mustProductId = (raw: string): ProductId => {
	const result = createProductId(raw);
	if (!result.ok) throw new Error(`invalid productId: ${raw}`);
	return result.value;
};

const makeConfiguration = (productId = "BTC-USD"): AgentConfiguration => {
	const parsed = parseAgentConfiguration({
		productId,
		strategyIds: ["rsi-reversion"],
		broker: { feeBps: 0, slippageBps: 0 },
	});
	if (!parsed.ok) throw new Error("invalid paper configuration fixture");
	return parsed.value;
};

const makeIntent = (overrides: Partial<OrderIntent> = {}): OrderIntent => ({
	clientOrderId: "ord-paper-test-001",
	decisionId: "dec-paper-test-001",
	strategyIds: ["rsi-reversion"],
	productId: mustProductId("BTC-USD"),
	side: "BUY",
	type: "MARKET",
	quantity: 0.1,
	limitPrice: null,
	...overrides,
});

const initialPortfolio = (
	overrides: Partial<PaperPortfolio> = {},
): PaperPortfolio => ({
	cash: 10_000,
	positionQuantity: 0,
	averagePrice: 0,
	...overrides,
});

interface TestDb {
	readonly db: DatabaseSync;
	readonly sql: SqlExecutor;
	readonly insertIntent: (
		clientOrderId: string,
		productId?: string | null,
		status?: string,
		executionJson?: string | null,
	) => void;
}

const openDatabases: DatabaseSync[] = [];

const createTestDb = (): TestDb => {
	const db = new DatabaseSync(":memory:");
	openDatabases.push(db);
	db.exec(`
		CREATE TABLE dodash_orders (
			client_order_id TEXT PRIMARY KEY,
			cycle_id TEXT NOT NULL,
			intent_json TEXT NOT NULL,
			status TEXT NOT NULL,
			exchange_order_id TEXT,
			execution_json TEXT,
			product_id TEXT,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		)
	`);

	const sql: SqlExecutor = <
		T = Record<string, string | number | boolean | null>,
	>(
		strings: TemplateStringsArray,
		...values: (string | number | boolean | null)[]
	): T[] => {
		const query = strings.join("?");
		const stmt = db.prepare(query);
		if (query.trimStart().toUpperCase().startsWith("SELECT")) {
			return stmt.all(...(values as never[])) as T[];
		}
		stmt.run(...(values as never[]));
		return [];
	};

	const insertIntent = (
		clientOrderId: string,
		productId: string | null = null,
		status = "INTENT_PERSISTED",
		executionJson: string | null = null,
	): void => {
		db.prepare(
			`INSERT INTO dodash_orders (
				client_order_id, cycle_id, intent_json, status,
				exchange_order_id, execution_json, product_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			clientOrderId,
			"cycle-1",
			"{}",
			status,
			null,
			executionJson,
			productId,
			1_700_000_000_000,
			1_700_000_000_000,
		);
	};

	return { db, sql, insertIntent };
};

afterEach(() => {
	for (const db of openDatabases.splice(0)) {
		db.close();
	}
});

describe("orderProductsLeaderFirst", () => {
	it("places BTC-USD before altcoins that sort earlier alphabetically while preserving relative order", () => {
		const products = [
			mustProductId("AAVE-USD"),
			mustProductId("AVAX-USD"),
			mustProductId("BTC-USD"),
			mustProductId("ETH-USD"),
		];
		expect(orderProductsLeaderFirst(products)).toEqual([
			"BTC-USD",
			"AAVE-USD",
			"AVAX-USD",
			"ETH-USD",
		]);
	});

	it("preserves existing order when BTC-USD is absent", () => {
		const products = [
			mustProductId("AAVE-USD"),
			mustProductId("AVAX-USD"),
			mustProductId("ETH-USD"),
		];
		expect(orderProductsLeaderFirst(products)).toEqual([
			"AAVE-USD",
			"AVAX-USD",
			"ETH-USD",
		]);
	});

	it("supports a custom leaderProductId", () => {
		const products = [
			mustProductId("AAVE-USD"),
			mustProductId("BTC-USD"),
			mustProductId("ETH-USD"),
		];
		expect(orderProductsLeaderFirst(products, "ETH-USD")).toEqual([
			"ETH-USD",
			"AAVE-USD",
			"BTC-USD",
		]);
	});
});

describe("reconcilePaperOrder", () => {
	it("returns CONFIRMED when dodash_orders already holds a CONFIRMED execution", async () => {
		const { sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		const confirmed: OrderSubmission = {
			status: "CONFIRMED",
			exchangeOrderId: "paper-ord-1",
			portfolio: { cash: 5_000, positionQuantity: 0.1, averagePrice: 50_000 },
			fill: {
				fillId: "fill-paper-1",
				clientOrderId: intent.clientOrderId,
				exchangeOrderId: "paper-ord-1",
				quantity: 0.1,
				price: 50_000,
				fee: 0,
				executedAt: 1_700_000_000_000,
			},
			realizedPnl: null,
		};
		insertIntent(
			intent.clientOrderId,
			intent.productId,
			"CONFIRMED",
			JSON.stringify(confirmed),
		);

		const result = await reconcilePaperOrder(sql, intent, intent.productId);
		expect(result).toEqual({ ok: true, value: confirmed });
	});

	it("returns REJECTED when the order is missing or not yet confirmed", async () => {
		const { sql, insertIntent } = createTestDb();
		const missingIntent = makeIntent({
			clientOrderId: "ord-missing",
		});
		const missingResult = await reconcilePaperOrder(sql, missingIntent);
		expect(missingResult).toEqual({
			ok: true,
			value: {
				status: "REJECTED",
				error: {
					phase: "execution",
					code: "ORDER_REJECTED",
					retryable: false,
				},
			},
		});

		const pendingIntent = makeIntent({
			clientOrderId: "ord-pending",
		});
		insertIntent(pendingIntent.clientOrderId, null, "INTENT_PERSISTED", null);
		const pendingResult = await reconcilePaperOrder(sql, pendingIntent);
		expect(pendingResult.ok).toBe(true);
		if (pendingResult.ok) {
			expect(pendingResult.value.status).toBe("REJECTED");
		}
	});

	it("returns RECONCILIATION_FAILURE on SQLite error", async () => {
		const failingSql: SqlExecutor = () => {
			throw new Error("sqlite read failure");
		};
		const result = await reconcilePaperOrder(failingSql, makeIntent());
		expect(result).toEqual({
			ok: false,
			error: {
				phase: "reconciliation",
				code: "RECONCILIATION_FAILURE",
				retryable: true,
			},
		});
	});
});

describe("submitPaperOrder", () => {
	it("executes a valid paper order and persists CONFIRMED state to SQLite", async () => {
		const { db, sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		insertIntent(intent.clientOrderId, intent.productId);

		const submission = await submitPaperOrder(
			sql,
			intent,
			50_000,
			initialPortfolio(),
			1_700_000_001_000,
			makeConfiguration("BTC-USD"),
			intent.productId,
		);

		expect(submission.status).toBe("CONFIRMED");
		if (submission.status !== "CONFIRMED") return;
		expect(submission.portfolio.cash).toBe(5_000);
		expect(submission.portfolio.positionQuantity).toBe(0.1);
		expect(submission.realizedPnl).toBeNull();

		const row = db
			.prepare(
				"SELECT status, exchange_order_id, execution_json FROM dodash_orders WHERE client_order_id = ?",
			)
			.get(intent.clientOrderId) as {
			status: string;
			exchange_order_id: string;
			execution_json: string;
		};
		expect(row.status).toBe("CONFIRMED");
		expect(row.exchange_order_id).toBe(submission.exchangeOrderId);
		expect(JSON.parse(row.execution_json)).toEqual(submission);
	});

	it("is idempotent: returns already-CONFIRMED order via reconciliation without double-executing", async () => {
		const { sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		const previouslyConfirmed: OrderSubmission = {
			status: "CONFIRMED",
			exchangeOrderId: "paper-original-id",
			portfolio: { cash: 5_000, positionQuantity: 0.1, averagePrice: 50_000 },
			fill: {
				fillId: "fill-paper-orig",
				clientOrderId: intent.clientOrderId,
				exchangeOrderId: "paper-original-id",
				quantity: 0.1,
				price: 50_000,
				fee: 0,
				executedAt: 1_700_000_000_000,
			},
			realizedPnl: null,
		};
		insertIntent(
			intent.clientOrderId,
			intent.productId,
			"CONFIRMED",
			JSON.stringify(previouslyConfirmed),
		);

		// Even with zero cash (which would fail a fresh BUY), reconciliation
		// short-circuits and returns the persisted CONFIRMED submission.
		const submission = await submitPaperOrder(
			sql,
			intent,
			55_000,
			initialPortfolio({ cash: 0 }),
			1_700_000_002_000,
			makeConfiguration("BTC-USD"),
			intent.productId,
		);

		expect(submission).toEqual(previouslyConfirmed);
	});

	it("returns REJECTED with paperRejectionError detail on invalid execution", async () => {
		const { sql, insertIntent } = createTestDb();
		const intent = makeIntent({ side: "SELL", quantity: 1 });
		insertIntent(intent.clientOrderId);

		const submission = await submitPaperOrder(
			sql,
			intent,
			50_000,
			initialPortfolio({ cash: 10_000, positionQuantity: 0 }),
			1_700_000_001_000,
			makeConfiguration("BTC-USD"),
		);

		expect(submission).toEqual({
			status: "REJECTED",
			error: paperRejectionError("INSUFFICIENT_POSITION"),
		});
	});

	it("returns UNKNOWN when SQLite write fails after paper execution", async () => {
		const writeFailingSql: SqlExecutor = (strings) => {
			const query = strings.join("?").trimStart().toUpperCase();
			if (query.startsWith("SELECT")) {
				return [];
			}
			throw new Error("sqlite write failure");
		};

		const submission = await submitPaperOrder(
			writeFailingSql,
			makeIntent(),
			50_000,
			initialPortfolio(),
			1_700_000_001_000,
			makeConfiguration("BTC-USD"),
		);

		expect(submission).toEqual({
			status: "UNKNOWN",
			error: {
				phase: "execution",
				code: "ORDER_OUTCOME_UNKNOWN",
				retryable: true,
			},
		});
	});
});
