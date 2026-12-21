import {
	createCandle,
	createOrderIntent,
	createProductId,
	TIMEFRAME_MILLISECONDS,
} from "@dodash/domain";
import {
	type PassiveObservation,
	type PassiveOrder,
	type PassiveResolution,
	paperPassiveOrderMachine,
	validatePassiveOrder,
} from "@dodash/models";
import { initialTransition, transition } from "xstate";
import { z } from "zod";
import type { SqlExecutor } from "./paper-order-store.js";
import type { CycleArtifacts } from "./types.js";

interface Storage {
	transactionSync<T>(operation: () => T): T;
}

interface ReservationRequest {
	readonly order: PassiveOrder;
	readonly cycleId: string;
	readonly currentQuantity: number;
	readonly decisionPrice: number;
	readonly makerFeeBps: number;
}

export interface PassiveReservation extends ReservationRequest {
	readonly convention: "NEXT_PRIMARY_CLOSE";
	readonly resolution: Exclude<
		PassiveResolution,
		{ kind: "WAIT" | "EXPIRE" }
	> | null;
}

const projectedQuantity = (order: PassiveOrder, currentQuantity: number) =>
	currentQuantity + (order.side === "BUY" ? order.quantity : -order.quantity);

const factsSchema = z
	.object({
		convention: z.literal("NEXT_PRIMARY_CLOSE"),
		cycleId: z.string().refine((id) => id.trim().length > 0),
		currentQuantity: z.number(),
		decisionPrice: z.number().positive(),
		makerFeeBps: z.number().nonnegative().lt(10_000),
		order: z
			.object({
				clientOrderId: z.string(),
				productId: z.string(),
				side: z.enum(["BUY", "SELL"]),
				quantity: z.number(),
				limitPrice: z.number(),
				decisionClose: z.number(),
				intervalMs: z.number(),
				priorStop: z
					.object({
						side: z.enum(["LONG", "SHORT"]),
						stopLossPrice: z.number(),
					})
					.readonly()
					.nullable(),
			})
			.refine((order) => validatePassiveOrder(order) === null)
			.readonly(),
	})
	.refine(({ order, currentQuantity, decisionPrice }) => {
		const projected = projectedQuantity(order, currentQuantity);
		return Number.isFinite(
			Math.max(Math.abs(projected), Math.abs(currentQuantity)) *
				Math.max(decisionPrice, order.limitPrice),
		);
	});

// Only non-expiring decisions remain in this journal. Broker confirmations
// and rejections belong to a future settlement workflow.
const verdictSchema = z
	.discriminatedUnion("kind", [
		z.object({
			kind: z.literal("FILL"),
			price: z.number(),
			effectiveAt: z.int(),
		}),
		z.object({ kind: z.literal("CANCEL"), reason: z.literal("PRIOR_STOP") }),
		z.object({
			kind: z.literal("FAIL"),
			reason: z.enum([
				"INVALID_TIME",
				"MISSING_EXECUTION_CANDLE",
				"INVALID_EXECUTION_CANDLE",
			]),
		}),
	])
	.readonly();

export const ensurePassiveSchema = (sql: SqlExecutor): void => {
	sql`
		CREATE TABLE IF NOT EXISTS dodash_passive_reservations (
			client_order_id TEXT NOT NULL PRIMARY KEY,
			product_id TEXT NOT NULL UNIQUE,
			cycle_id TEXT NOT NULL UNIQUE,
			intent_json TEXT NOT NULL,
			triggered_at INTEGER NOT NULL,
			reservation_json TEXT NOT NULL,
			resolution_json TEXT
		)
	`;
	sql`
		CREATE INDEX IF NOT EXISTS idx_dodash_orders_passive_pending
		ON dodash_orders (client_order_id) WHERE status = 'PASSIVE_PENDING'
	`;
};

interface ReservationRow {
	client_order_id: string;
	product_id: string;
	cycle_id: string;
	intent_json: string;
	triggered_at: number;
	reservation_json: string;
	resolution_json: string | null;
	artifacts_json: string | null;
}

const matchesRisk = (
	{ order, currentQuantity, decisionPrice }: ReservationRequest,
	{ risk }: CycleArtifacts,
) => {
	if (risk?.status !== "APPROVED") return false;
	const quantity = Math.abs(projectedQuantity(order, currentQuantity));
	const notional = risk.projectedPositionNotional;
	// Only a reduction can use the portfolio's flat-quantity threshold.
	return (
		Number.isFinite(risk.stopLossPrice) &&
		risk.stopLossPrice > 0 &&
		Number.isFinite(risk.takeProfitPrice) &&
		risk.takeProfitPrice > 0 &&
		Number.isFinite(risk.projectedGrossExposure) &&
		risk.projectedGrossExposure >= notional &&
		(notional === quantity * Math.max(decisionPrice, order.limitPrice) ||
			(quantity < Math.abs(currentQuantity) &&
				quantity <= 1e-12 &&
				notional === 0))
	);
};

const matchesProtection = (
	{ order, currentQuantity }: ReservationRequest,
	{ paperProtection }: CycleArtifacts,
) => {
	const stop = order.priorStop;
	if (currentQuantity === 0) return stop === null && paperProtection == null;
	return (
		stop !== null &&
		stop.side === (currentQuantity > 0 ? "LONG" : "SHORT") &&
		stop.side === paperProtection?.side &&
		stop.stopLossPrice === paperProtection.stopLossPrice
	);
};

const decodeReservation = (row: ReservationRow): PassiveReservation => {
	const facts = factsSchema.parse(JSON.parse(row.reservation_json));
	const { order } = facts;
	const resolution =
		row.resolution_json === null
			? null
			: verdictSchema.parse(JSON.parse(row.resolution_json));
	const product = createProductId(order.productId);
	if (row.artifacts_json === null) throw new Error("INVALID_PASSIVE_PARENT");
	const artifacts: CycleArtifacts = JSON.parse(row.artifacts_json);
	const { order: intent, market } = artifacts;
	const last = market?.candles.at(-1);
	if (
		!product.ok ||
		product.value !== row.product_id ||
		order.productId !== row.product_id ||
		order.clientOrderId !== row.client_order_id ||
		facts.cycleId !== row.cycle_id ||
		artifacts.cycleId !== row.cycle_id ||
		artifacts.triggeredAt !== row.triggered_at ||
		!Number.isSafeInteger(row.triggered_at) ||
		row.triggered_at < order.decisionClose ||
		row.triggered_at >= order.decisionClose + order.intervalMs ||
		!matchesRisk(facts, artifacts) ||
		!matchesProtection(facts, artifacts) ||
		artifacts.execution !== undefined ||
		market?.productId !== order.productId ||
		TIMEFRAME_MILLISECONDS[market.timeframe] !== order.intervalMs ||
		!last ||
		!createCandle(last).ok ||
		last.start + order.intervalMs !== order.decisionClose ||
		last.close !== facts.decisionPrice ||
		intent?.type !== "LIMIT" ||
		!createOrderIntent(intent).ok ||
		JSON.stringify(intent) !== row.intent_json ||
		intent.clientOrderId !== order.clientOrderId ||
		intent.productId !== order.productId ||
		intent.side !== order.side ||
		intent.quantity !== order.quantity ||
		intent.limitPrice !== order.limitPrice ||
		(resolution?.kind === "CANCEL" && !order.priorStop) ||
		(resolution?.kind === "FILL" &&
			(resolution.price !== order.limitPrice ||
				resolution.effectiveAt !== order.decisionClose + order.intervalMs))
	)
		throw new Error("INVALID_PASSIVE_RESERVATION");
	return Object.freeze({ ...facts, resolution });
};

/** A missing counterpart on either side invalidates the entire portfolio view. */
export const readPassiveReservations = (
	sql: SqlExecutor,
): readonly PassiveReservation[] | null => {
	try {
		const orphan = sql`
			SELECT 1 FROM dodash_orders o WHERE o.status = 'PASSIVE_PENDING'
			AND NOT EXISTS (
				SELECT 1 FROM dodash_passive_reservations r WHERE r.client_order_id = o.client_order_id
			) LIMIT 1
		`;
		if (orphan.length) return null;
		const rows = sql<ReservationRow>`
			SELECT r.*, c.artifacts_json
			FROM dodash_passive_reservations r
			LEFT JOIN dodash_orders o ON o.client_order_id = r.client_order_id
				AND o.product_id = r.product_id AND o.cycle_id = r.cycle_id
				AND o.status = 'PASSIVE_PENDING' AND o.intent_json = r.intent_json
				AND o.exchange_order_id IS NULL AND o.execution_json IS NULL
			LEFT JOIN dodash_cycles c ON c.cycle_id = o.cycle_id AND c.product_id = r.product_id
				AND c.triggered_at = r.triggered_at AND c.outcome = 'RUNNING' AND c.completed_at IS NULL
				AND c.error_json IS NULL
			ORDER BY r.product_id
		`;
		return Object.freeze(rows.map(decodeReservation));
	} catch {
		return null;
	}
};

// Throw inside transactionSync, translate errors only after rollback.
const atomic = <T>(storage: Storage, operation: () => T): T | null => {
	try {
		return storage.transactionSync(operation);
	} catch {
		return null;
	}
};

const requireOneRow = (rows: readonly unknown[]) => {
	if (rows.length !== 1) throw new Error("PASSIVE_WRITE_CONFLICT");
};

export const reservePassiveOrder = (
	sql: SqlExecutor,
	storage: Storage,
	request: ReservationRequest,
): PassiveReservation | null =>
	atomic(storage, () => {
		const facts = factsSchema.parse({
			convention: "NEXT_PRIMARY_CLOSE",
			...request,
		});
		const {
			cycleId,
			order: { clientOrderId, productId },
		} = facts;
		const journal = readPassiveReservations(sql);
		if (!journal) return null;
		const previous = journal.find(
			(r) => r.order.clientOrderId === clientOrderId,
		);
		if (previous) {
			return JSON.stringify(factsSchema.parse(previous)) ===
				JSON.stringify(facts)
				? previous
				: null;
		}
		const now = Date.now();
		requireOneRow(sql`
		UPDATE dodash_orders SET status = 'PASSIVE_PENDING', updated_at = ${now}
		WHERE client_order_id = ${clientOrderId} AND product_id = ${productId} AND cycle_id = ${cycleId}
			AND status = 'INTENT_PERSISTED' AND execution_json IS NULL AND exchange_order_id IS NULL
		RETURNING client_order_id
	`);
		requireOneRow(sql`
		INSERT INTO dodash_passive_reservations (
			client_order_id, product_id, cycle_id, intent_json, triggered_at, reservation_json
		)
		SELECT o.client_order_id, o.product_id, o.cycle_id, o.intent_json, c.triggered_at, ${JSON.stringify(facts)}
		FROM dodash_orders o JOIN dodash_cycles c ON c.cycle_id = o.cycle_id
		WHERE o.client_order_id = ${clientOrderId} AND o.status = 'PASSIVE_PENDING'
		RETURNING client_order_id
	`);
		// Reuse the same proof checks on first write and after a restart.
		const stored = readPassiveReservations(sql)?.find(
			(r) => r.order.clientOrderId === clientOrderId,
		);
		if (!stored) throw new Error("INVALID_PASSIVE_RESERVATION");
		return stored;
	});

export const observePassiveOrder = (
	sql: SqlExecutor,
	storage: Storage,
	identity: {
		readonly cycleId: string;
		readonly productId: string;
		readonly clientOrderId: string;
		readonly currentQuantity: number;
	},
	observation: PassiveObservation,
	observedAt: number,
): PassiveResolution | null =>
	atomic(storage, () => {
		const { cycleId, productId, clientOrderId } = identity;
		const active = readPassiveReservations(sql)?.find(
			(r) =>
				r.cycleId === cycleId &&
				r.order.productId === productId &&
				r.order.clientOrderId === clientOrderId,
		);
		if (!active || active.currentQuantity !== identity.currentQuantity)
			return null;
		if (active.resolution) return active.resolution;
		const [pending] = initialTransition(paperPassiveOrderMachine, active.order);
		const [observed] = transition(paperPassiveOrderMachine, pending, {
			type: "CANDLE_OBSERVED",
			observation,
			observedAt,
		});
		const { resolution } = observed.context;
		if (!resolution || resolution.kind === "WAIT") return resolution;
		if (!observed.matches("expired")) {
			requireOneRow(sql`
			UPDATE dodash_passive_reservations SET resolution_json = ${JSON.stringify(resolution)}
			WHERE client_order_id = ${clientOrderId} AND cycle_id = ${cycleId} AND product_id = ${productId}
				AND resolution_json IS NULL RETURNING client_order_id
		`);
			return resolution;
		}
		requireOneRow(sql`
		UPDATE dodash_orders SET status = 'EXPIRED', updated_at = ${observedAt}
		WHERE client_order_id = ${clientOrderId} AND cycle_id = ${cycleId} AND product_id = ${productId}
			AND status = 'PASSIVE_PENDING' AND exchange_order_id IS NULL AND execution_json IS NULL
		RETURNING client_order_id
	`);
		requireOneRow(sql`
		UPDATE dodash_cycles SET completed_at = ${observedAt}, updated_at = ${observedAt},
			phase = 'persisting', outcome = 'ORDER_EXPIRED'
		WHERE cycle_id = ${cycleId} AND product_id = ${productId} AND outcome = 'RUNNING'
			AND completed_at IS NULL RETURNING cycle_id
	`);
		requireOneRow(sql`
		DELETE FROM dodash_passive_reservations WHERE client_order_id = ${clientOrderId}
			AND cycle_id = ${cycleId} AND product_id = ${productId}
			AND resolution_json IS NULL RETURNING client_order_id
	`);
		return resolution;
	});
