import {
	createProductId,
	type OrderIntent,
	type ProductId,
} from "@dodash/domain";
import type { PaperPortfolio } from "@dodash/paper-execution";
import { describe, expect, it } from "vitest";
import {
	type AgentConfiguration,
	parseAgentConfiguration,
} from "../src/configuration.js";
import {
	orderProductsLeaderFirst,
	paperRejectionError,
	readPaperOrder,
	reconcilePaperOrder,
	type SqlExecutor,
	submitPaperOrder,
} from "../src/paper-order-store.js";
import type { OrderSubmission } from "../src/types.js";
import { createSqliteStorage } from "./sqlite-storage.js";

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

const cycle = { cycleId: "cycle-1", triggeredAt: 1_700_000_000_000 };
const otherCycle = { ...cycle, cycleId: "cycle-2" };
const otherTime = { ...cycle, triggeredAt: cycle.triggeredAt + 1 };

const confirmedOrder = (intent: OrderIntent, executedAt = cycle.triggeredAt) =>
	({
		status: "CONFIRMED",
		exchangeOrderId: `paper:${intent.clientOrderId}`,
		portfolio: { cash: 5_000, positionQuantity: 0.1, averagePrice: 50_000 },
		fill: {
			fillId: `paper:${intent.clientOrderId}:${executedAt}`,
			clientOrderId: intent.clientOrderId,
			exchangeOrderId: `paper:${intent.clientOrderId}`,
			quantity: intent.quantity,
			price: 50_000,
			fee: 0,
			executedAt,
		},
		realizedPnl: null,
	}) satisfies OrderSubmission;

const submit = (sql: SqlExecutor, intent: OrderIntent, productId?: ProductId) =>
	submitPaperOrder(
		sql,
		intent,
		55_000,
		initialPortfolio(),
		cycle,
		makeConfiguration(),
		productId,
	);

const createTestDb = () => {
	const { db, sql } = createSqliteStorage();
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

	const insertIntent = (
		intent: OrderIntent,
		productId: string | null = null,
		confirmation?: Extract<OrderSubmission, { status: "CONFIRMED" }>,
	): void => {
		db.prepare(
			`INSERT INTO dodash_orders (
				client_order_id, cycle_id, intent_json, status,
				exchange_order_id, execution_json, product_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			intent.clientOrderId,
			cycle.cycleId,
			JSON.stringify(intent),
			confirmation?.status ?? "INTENT_PERSISTED",
			confirmation?.exchangeOrderId ?? null,
			confirmation ? JSON.stringify(confirmation) : null,
			productId,
			cycle.triggeredAt + 300,
			cycle.triggeredAt + 300,
		);
	};

	return { db, sql, insertIntent };
};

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

describe("readPaperOrder", () => {
	it("requires the persisted cycle when recovering an execution for a specific cycle", () => {
		const { sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		const confirmed = confirmedOrder(intent);
		insertIntent(intent, intent.productId, confirmed);
		expect(readPaperOrder(sql, intent, cycle, intent.productId)).toEqual({
			ok: true,
			value: confirmed,
		});
		expect(
			readPaperOrder(sql, intent, otherCycle, intent.productId),
		).toMatchObject({
			ok: false,
			error: { code: "RECONCILIATION_FAILURE" },
		});
	});

	it("round-trips an underwater short cover with zero cash and negative realized PnL", async () => {
		const { sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		insertIntent(intent);
		const confirmation = await submitPaperOrder(
			sql,
			intent,
			55_000,
			initialPortfolio({
				cash: 2_000,
				positionQuantity: -0.1,
				averagePrice: 10_000,
			}),
			cycle,
			{ ...makeConfiguration(), strategyOptions: { positionAware: true } },
		);
		expect(confirmation).toMatchObject({
			status: "CONFIRMED",
			portfolio: { cash: 0, positionQuantity: 0, averagePrice: 0 },
			realizedPnl: -4_500,
		});
		expect(readPaperOrder(sql, intent, cycle)).toEqual({
			ok: true,
			value: confirmation,
		});
	});
});

describe("reconcilePaperOrder", () => {
	it("returns CONFIRMED when dodash_orders already holds a CONFIRMED execution", async () => {
		const { sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		const confirmed = confirmedOrder(intent);
		insertIntent(intent, intent.productId, confirmed);

		const result = await reconcilePaperOrder(
			sql,
			intent,
			cycle,
			intent.productId,
		);
		expect(result).toEqual({ ok: true, value: confirmed });
	});

	it("returns REJECTED when the order is missing or not yet confirmed", async () => {
		const { sql, insertIntent } = createTestDb();
		const missingIntent = makeIntent({
			clientOrderId: "ord-missing",
		});
		const missingResult = await reconcilePaperOrder(sql, missingIntent, cycle);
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
		insertIntent(pendingIntent);
		const pendingResult = await reconcilePaperOrder(sql, pendingIntent, cycle);
		expect(pendingResult.ok).toBe(true);
		if (pendingResult.ok) {
			expect(pendingResult.value.status).toBe("REJECTED");
		}
	});

	it("returns RECONCILIATION_FAILURE on SQLite error", async () => {
		const failingSql: SqlExecutor = () => {
			throw new Error("sqlite read failure");
		};
		const result = await reconcilePaperOrder(failingSql, makeIntent(), cycle);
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
		insertIntent(intent, intent.productId);

		const submission = await submitPaperOrder(
			sql,
			intent,
			50_000,
			initialPortfolio(),
			cycle,
			makeConfiguration("BTC-USD"),
			intent.productId,
		);

		expect(submission.status).toBe("CONFIRMED");
		if (submission.status !== "CONFIRMED") return;
		expect(submission.fill?.executedAt).toBe(cycle.triggeredAt);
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
		const previouslyConfirmed = confirmedOrder(intent);
		insertIntent(intent, intent.productId, previouslyConfirmed);

		// Even with zero cash (which would fail a fresh BUY), reconciliation
		// short-circuits and returns the persisted CONFIRMED submission.
		const submission = await submitPaperOrder(
			sql,
			intent,
			55_000,
			initialPortfolio({ cash: 0 }),
			cycle,
			makeConfiguration("BTC-USD"),
			intent.productId,
		);

		expect(submission).toEqual(previouslyConfirmed);
	});

	it("returns REJECTED with paperRejectionError detail on invalid execution", async () => {
		const { sql, insertIntent } = createTestDb();
		const intent = makeIntent({ side: "SELL", quantity: 1 });
		insertIntent(intent);

		const submission = await submitPaperOrder(
			sql,
			intent,
			50_000,
			initialPortfolio({ cash: 10_000, positionQuantity: 0 }),
			cycle,
			makeConfiguration("BTC-USD"),
		);

		expect(submission).toEqual({
			status: "REJECTED",
			error: paperRejectionError("INSUFFICIENT_POSITION"),
		});
	});

	it("confirms a mono-product intent only once even with two different submission prices", async () => {
		const { db, sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		insertIntent(intent);
		db.exec(`
			CREATE TABLE writes (status TEXT);
			CREATE TRIGGER count_writes AFTER UPDATE ON dodash_orders
			BEGIN INSERT INTO writes VALUES (NEW.status); END
		`);
		const [first, second] = await Promise.all([
			submit(sql, intent),
			submitPaperOrder(
				sql,
				intent,
				60_000,
				initialPortfolio(),
				cycle,
				makeConfiguration(),
			),
		]);
		expect(first).toMatchObject({
			status: "CONFIRMED",
			fill: { price: 55_000 },
		});
		expect(second).toEqual(first);
		expect(db.prepare("SELECT * FROM writes").all()).toEqual([
			{ status: "CONFIRMED" },
		]);
		expect(await reconcilePaperOrder(sql, intent, cycle)).toEqual({
			ok: true,
			value: first,
		});
	});

	it("does not execute after a read failure, even when SQLite would allow an update", async () => {
		const { db, sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		insertIntent(intent);
		const failRead: SqlExecutor = (strings, ...values) => {
			if (strings[0]?.trimStart().startsWith("SELECT"))
				throw new Error("read failure");
			return sql(strings, ...values);
		};
		expect(await submit(failRead, intent)).toMatchObject({
			status: "UNKNOWN",
			error: { code: "ORDER_OUTCOME_UNKNOWN", retryable: true },
		});
		expect(db.prepare("SELECT status FROM dodash_orders").get()).toEqual({
			status: "INTENT_PERSISTED",
		});
	});

	it("cannot confirm without a persisted intent", async () => {
		const { sql } = createTestDb();
		expect((await submit(sql, makeIntent())).status).toBe("UNKNOWN");
	});

	it("cannot execute a pending intent persisted by a different cycle", async () => {
		const { sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		insertIntent(intent);
		const result = await submitPaperOrder(
			sql,
			intent,
			55_000,
			initialPortfolio(),
			otherCycle,
			makeConfiguration(),
		);
		expect(result.status).toBe("UNKNOWN");
		expect(readPaperOrder(sql, intent, cycle)).toEqual({
			ok: true,
			value: "INTENT_PERSISTED",
		});
	});

	it.each([otherCycle, otherTime])(
		"refuses a confirmed execution for a mismatched cycle (%o)",
		async (requestedCycle) => {
			const { sql, insertIntent } = createTestDb();
			const intent = makeIntent();
			const original = confirmedOrder(intent);
			insertIntent(intent, intent.productId, original);
			const result = await submitPaperOrder(
				sql,
				intent,
				55_000,
				initialPortfolio(),
				requestedCycle,
				makeConfiguration(),
				intent.productId,
			);
			expect(result.status).toBe("UNKNOWN");
			expect(
				await reconcilePaperOrder(
					sql,
					intent,
					requestedCycle,
					intent.productId,
				),
			).toMatchObject({
				ok: false,
				error: { code: "RECONCILIATION_FAILURE" },
			});
			expect(readPaperOrder(sql, intent, cycle, intent.productId)).toEqual({
				ok: true,
				value: original,
			});
		},
	);

	it("does not submit a mono-product intent against another product's account", async () => {
		const { sql, insertIntent } = createTestDb();
		const intent = makeIntent({ productId: mustProductId("ETH-USD") });
		insertIntent(intent);
		expect((await submit(sql, intent)).status).toBe("UNKNOWN");
		expect(readPaperOrder(sql, intent, cycle)).toEqual({
			ok: true,
			value: "INTENT_PERSISTED",
		});
	});

	it.each([
		[
			"mono-product caller on multi-product row",
			mustProductId("BTC-USD"),
			undefined,
		],
		[
			"multi-product caller on mono-product row",
			null,
			mustProductId("BTC-USD"),
		],
		["wrong product", mustProductId("BTC-USD"), mustProductId("ETH-USD")],
		[
			"slot and intent mismatch",
			mustProductId("ETH-USD"),
			mustProductId("ETH-USD"),
		],
	] as const)("never confirms with %s", async (_, slot, productId) => {
		const { db, sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		insertIntent(intent, slot);
		expect((await submit(sql, intent, productId)).status).toBe("UNKNOWN");
		expect((await reconcilePaperOrder(sql, intent, cycle, productId)).ok).toBe(
			false,
		);
		expect(db.prepare("SELECT status FROM dodash_orders").get()).toEqual({
			status: "INTENT_PERSISTED",
		});
	});

	it.each(["INTENT_PERSISTED", "CONFIRMED"])(
		"rejects a reused key with a different %s intent",
		async (status) => {
			const { db, sql, insertIntent } = createTestDb();
			const intent = makeIntent();
			insertIntent(
				intent,
				null,
				status === "CONFIRMED" ? confirmedOrder(intent) : undefined,
			);
			const other = makeIntent({ quantity: 0.2 });
			expect((await submit(sql, other)).status).toBe("UNKNOWN");
			expect(await reconcilePaperOrder(sql, other, cycle)).toMatchObject({
				ok: false,
				error: { code: "RECONCILIATION_FAILURE" },
			});
			expect(db.prepare("SELECT status FROM dodash_orders").get()).toEqual({
				status,
			});
		},
	);

	it.each([
		null,
		"{",
		'{"status":"CONFIRMED"}',
		'{"status":"REJECTED"}',
		JSON.stringify({
			...confirmedOrder(makeIntent()),
			portfolio: initialPortfolio({ cash: -1 }),
		}),
		JSON.stringify(confirmedOrder(makeIntent({ clientOrderId: "other" }))),
		JSON.stringify(confirmedOrder(makeIntent({ quantity: 0.5 }))),
	])("does not overwrite a corrupt confirmation (case %#)", async (json) => {
		const { db, sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		insertIntent(intent, intent.productId, confirmedOrder(intent));
		db.prepare("UPDATE dodash_orders SET execution_json = ?").run(json);
		expect(
			await reconcilePaperOrder(sql, intent, cycle, intent.productId),
		).toMatchObject({
			ok: false,
			error: { code: "RECONCILIATION_FAILURE" },
		});
		expect((await submit(sql, intent, intent.productId)).status).toBe(
			"UNKNOWN",
		);
		expect(
			db.prepare("SELECT execution_json FROM dodash_orders").get(),
		).toEqual({ execution_json: json });
	});

	it("never reopens a terminal rejection after prices or available cash change", async () => {
		const { db, sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		insertIntent(intent);
		db.exec("UPDATE dodash_orders SET status = 'REJECTED'");
		const duplicate = await submit(sql, intent);
		expect(duplicate).toMatchObject({ status: "REJECTED", error: { code: "ORDER_REJECTED", retryable: false } });
		expect(await reconcilePaperOrder(sql, intent, cycle)).toEqual({ ok: true, value: duplicate });
		expect(db.prepare("SELECT status, execution_json FROM dodash_orders").get()).toEqual({
			status: "REJECTED", execution_json: null,
		});
	});

	it("never reopens an intention with an unresolved submission", async () => {
		const { db, sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		insertIntent(intent);
		db.exec("UPDATE dodash_orders SET status = 'SUBMITTING'");
		expect((await submit(sql, intent)).status).toBe("UNKNOWN");
		expect(await reconcilePaperOrder(sql, intent, cycle)).toMatchObject({
			ok: false,
			error: { code: "RECONCILIATION_FAILURE" },
		});
		expect(db.prepare("SELECT status FROM dodash_orders").get()).toEqual({
			status: "SUBMITTING",
		});
	});

	it("reconciles a committed update when the caller lost the acknowledgement", async () => {
		const { sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		insertIntent(intent);
		const lostAck: SqlExecutor = (strings, ...values) => {
			if (strings[0]?.trimStart().startsWith("UPDATE")) {
				sql(strings, ...values);
				throw new Error("acknowledgement lost");
			}
			return sql(strings, ...values);
		};
		expect((await submit(lostAck, intent)).status).toBe("UNKNOWN");
		const result = await reconcilePaperOrder(sql, intent, cycle);
		expect(result).toMatchObject({
			ok: true,
			value: { status: "CONFIRMED", fill: { price: 55_000 } },
		});
	});

	it.each(["RAISE(IGNORE)", "RAISE(ABORT, 'write failed')"])(
		"returns UNKNOWN on an unapplied update (%s)",
		async (failure) => {
			const { db, sql, insertIntent } = createTestDb();
			const intent = makeIntent();
			insertIntent(intent);
			db.exec(`
				CREATE TRIGGER block_confirmation BEFORE UPDATE ON dodash_orders
				BEGIN SELECT ${failure}; END
			`);
			expect(await submit(sql, intent)).toEqual({
				status: "UNKNOWN",
				error: {
					phase: "execution",
					code: "ORDER_OUTCOME_UNKNOWN",
					retryable: true,
				},
			});
			expect(db.prepare("SELECT status FROM dodash_orders").get()).toEqual({
				status: "INTENT_PERSISTED",
			});
		},
	);

	it("does not commit when a concurrent writer changes the cycle of the pending intent", async () => {
		const { db, sql, insertIntent } = createTestDb();
		const intent = makeIntent();
		insertIntent(intent);
		const racingSql: SqlExecutor = (strings, ...values) => {
			if (strings[0]?.trimStart().startsWith("UPDATE")) {
				db.prepare("UPDATE dodash_orders SET cycle_id = ?").run(
					otherCycle.cycleId,
				);
			}
			return sql(strings, ...values);
		};
		expect((await submit(racingSql, intent)).status).toBe("UNKNOWN");
		expect(readPaperOrder(sql, intent, otherCycle)).toEqual({
			ok: true,
			value: "INTENT_PERSISTED",
		});
	});

	it.each([
		["same cycle", cycle, true],
		["different cycle ID", otherCycle, false],
		["different fill time", otherTime, false],
	] as const)(
		"checks a competing confirmation before reusing it (%s)",
		async (_, competingCycle, matches) => {
			const { db, sql, insertIntent } = createTestDb();
			const intent = makeIntent();
			insertIntent(intent, intent.productId);
			const winner = confirmedOrder(intent, competingCycle.triggeredAt);
			const racingSql: SqlExecutor = (strings, ...values) => {
				if (strings[0]?.trimStart().startsWith("UPDATE")) {
					db.prepare(
						"UPDATE dodash_orders SET status = 'CONFIRMED', cycle_id = ?, exchange_order_id = ?, execution_json = ?",
					).run(
						competingCycle.cycleId,
						winner.exchangeOrderId,
						JSON.stringify(winner),
					);
				}
				return sql(strings, ...values);
			};
			const submission = await submit(racingSql, intent, intent.productId);
			if (matches) expect(submission).toEqual(winner);
			else expect(submission.status).toBe("UNKNOWN");
			expect(
				await reconcilePaperOrder(
					sql,
					intent,
					competingCycle,
					intent.productId,
				),
			).toEqual({
				ok: true,
				value: winner,
			});
		},
	);
});
