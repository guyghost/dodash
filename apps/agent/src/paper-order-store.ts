import {
	err,
	type OrderIntent,
	ok,
	type ProductId,
	type Result,
} from "@dodash/domain";
import type { WorkflowError } from "@dodash/models";
import {
	executePaperOrder,
	type PaperPortfolio,
} from "@dodash/paper-execution";
import { z } from "zod";
import type { AgentConfiguration } from "./configuration.js";
import type { PersistedTradingMachine } from "./machine-session.js";
import type { PaperEvidenceStore } from "./paper-cycle-evidence.js";
import type { PassiveStore } from "./passive-store.js";
import type { CycleInvocationIdentity } from "./state.js";
import type { CycleArtifacts, OrderSubmission, PaperSettlement } from "./types.js";
import {
	executionWorkflowError,
	reconciliationWorkflowError,
	storageWorkflowError,
} from "./workflow-errors.js";

/**
 * Interface minimale correspondant à `Agent.sql` (tagged template SQLite du
 * Durable Object), permettant de tester le store paper sans instancier un DO.
 */
export type SqlExecutor = <
	T = Record<string, string | number | boolean | null>,
>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[];

/**
 * Place le produit leader (par défaut `BTC-USD`) en tête de liste lorsqu'il
 * est présent, en conservant l'ordre relatif existant de tous les autres
 * produits (y compris ceux qui précèdent `BTC-USD` alphabétiquement).
 */
export const orderProductsLeaderFirst = (
	productIds: readonly ProductId[],
	leaderProductId: string = "BTC-USD",
): readonly ProductId[] => {
	const leader = productIds.find((productId) => productId === leaderProductId);
	if (leader === undefined) {
		return Object.freeze([...productIds]);
	}
	return Object.freeze([
		leader,
		...productIds.filter((productId) => productId !== leader),
	]);
};

/** Refus broker paper : porte le code fin fermé de l'exécution pure (dao #47). */
export const paperRejectionError = (detail: string): WorkflowError => ({
	...executionWorkflowError("ORDER_REJECTED", false),
	detail,
});

const confirmationSchema = z.object({
	status: z.literal("CONFIRMED"),
	exchangeOrderId: z.string().min(1),
	portfolio: z
		.object({
			cash: z.number().nonnegative(),
			positionQuantity: z.number(),
			averagePrice: z.number().nonnegative(),
		})
		.refine(
			({ positionQuantity, averagePrice }) =>
				(positionQuantity === 0) === (averagePrice === 0),
		),
	fill: z.object({
		fillId: z.string().min(1),
		clientOrderId: z.string(),
		exchangeOrderId: z.string(),
		quantity: z.number().positive(),
		price: z.number().positive(),
		fee: z.number().nonnegative(),
		executedAt: z.int().nonnegative(),
	}),
	realizedPnl: z.number().nullable().default(null),
});

type PaperCycle = Pick<CycleInvocationIdentity, "cycleId" | "triggeredAt">;

export type StoredPaperOrder =
	| "MISSING"
	| "INTENT_PERSISTED"
	| "REJECTED"
	| z.infer<typeof confirmationSchema>;

export const readPaperOrder = (
	sql: SqlExecutor,
	intent: OrderIntent,
	cycle: PaperCycle,
	productId?: ProductId,
): Result<StoredPaperOrder, WorkflowError> => {
	try {
		const row = sql<{
			cycle_id: string;
			product_id: string | null;
			intent_json: string;
			status: string;
			exchange_order_id: string | null;
			execution_json: string | null;
		}>`
			SELECT cycle_id, product_id, intent_json, status, exchange_order_id, execution_json
			FROM dodash_orders WHERE client_order_id = ${intent.clientOrderId}
		`.at(0);
		if (!row) return ok("MISSING");
		if (
			cycle.cycleId !== row.cycle_id ||
			row.product_id !== (productId ?? null) ||
			(productId !== undefined && intent.productId !== productId) ||
			row.intent_json !== JSON.stringify(intent)
		) {
			return err(reconciliationWorkflowError());
		}

		if (
			(row.status === "INTENT_PERSISTED" || row.status === "REJECTED") &&
			row.exchange_order_id === null &&
			row.execution_json === null
		) {
			return ok(row.status);
		}
		if (row.status !== "CONFIRMED" || row.execution_json === null) {
			return err(reconciliationWorkflowError());
		}
		const confirmation = confirmationSchema.parse(
			JSON.parse(row.execution_json),
		);
		const { fill, exchangeOrderId } = confirmation;
		if (
			exchangeOrderId !== row.exchange_order_id ||
			exchangeOrderId !== `paper:${intent.clientOrderId}` ||
			fill.exchangeOrderId !== exchangeOrderId ||
			fill.executedAt !== cycle.triggeredAt ||
			fill.fillId !== `${exchangeOrderId}:${fill.executedAt}` ||
			fill.clientOrderId !== intent.clientOrderId ||
			fill.quantity !== intent.quantity ||
			(intent.type === "LIMIT" && fill.price !== intent.limitPrice)
		) {
			return err(reconciliationWorkflowError());
		}

		return ok(confirmation);
	} catch {
		return err(reconciliationWorkflowError());
	}
};

const unknownSubmission = (): OrderSubmission => ({
	status: "UNKNOWN",
	error: executionWorkflowError("ORDER_OUTCOME_UNKNOWN", true),
});

const rejectedSubmission = (): OrderSubmission => ({
	status: "REJECTED",
	error: executionWorkflowError("ORDER_REJECTED", false),
});

export const reconcilePaperOrder = async (
	sql: SqlExecutor,
	intent: OrderIntent,
	cycle: PaperCycle,
	productId?: ProductId,
): Promise<Result<OrderSubmission, WorkflowError>> => {
	const stored = readPaperOrder(sql, intent, cycle, productId);
	if (!stored.ok) return stored;
	// En paper, une lecture fiable sans exécution persistée établit l’absence de fill.
	return ok(typeof stored.value === "string" ? rejectedSubmission() : stored.value);
};

export const submitPaperOrder = async (
	sql: SqlExecutor,
	intent: OrderIntent,
	marketPrice: number,
	portfolio: PaperPortfolio,
	cycle: PaperCycle,
	configuration: AgentConfiguration,
	productId?: ProductId,
	confirmation?: {
		transactionSync: (write: () => boolean) => boolean;
		evidence: Pick<PaperEvidenceStore, "fill">;
		passive?: PassiveStore;
	},
): Promise<OrderSubmission> => {
	if (configuration.passiveExecution === "NEXT_PRIMARY_CLOSE" &&
		(intent.type === "LIMIT" || !confirmation?.passive)) return unknownSubmission();
	if (configuration.productId !== intent.productId) return unknownSubmission();
	const stored = readPaperOrder(sql, intent, cycle, productId);
	if (!stored.ok || stored.value === "MISSING") return unknownSubmission();
	if (stored.value === "REJECTED") return rejectedSubmission();
	if (stored.value !== "INTENT_PERSISTED") return stored.value;

	const allowPaperShort =
		configuration.executionMode === "paper" &&
		configuration.strategyOptions?.positionAware === true;
	const execution = executePaperOrder(
		portfolio,
		intent,
		marketPrice,
		cycle.triggeredAt,
		allowPaperShort
			? { ...configuration.broker, allowShort: true }
			: configuration.broker,
	);
	if (!execution.ok) {
		return {
			status: "REJECTED",
			error: paperRejectionError(execution.error.code),
		};
	}
	const submission: OrderSubmission = {
		status: "CONFIRMED",
		exchangeOrderId: execution.value.trade.fill.exchangeOrderId,
		portfolio: execution.value.portfolio,
		fill: execution.value.trade.fill,
		realizedPnl:
			execution.value.trade.closedQuantity > 0
				? execution.value.trade.realizedPnl
				: null,
	};

	try {
		const confirm = (): boolean => {
			// IS compare aussi le créneau mono-produit (NULL). Un seul appel
			// peut transformer l’intention persistée en exécution durable.
			const updated = sql<{ client_order_id: string }>`
				UPDATE dodash_orders SET
					status = 'CONFIRMED',
					exchange_order_id = ${submission.exchangeOrderId},
					execution_json = ${JSON.stringify(submission)},
					updated_at = ${Date.now()}
				WHERE client_order_id = ${intent.clientOrderId}
					AND cycle_id = ${cycle.cycleId}
					AND product_id IS ${productId ?? null}
					AND intent_json = ${JSON.stringify(intent)}
					AND status = 'INTENT_PERSISTED'
					AND exchange_order_id IS NULL AND execution_json IS NULL
				RETURNING client_order_id
			`;
			if (updated[0]?.client_order_id !== intent.clientOrderId) return false;
			confirmation?.passive?.advanceMarket(intent);
			confirmation?.evidence.fill(cycle.cycleId, submission);
			return true;
		};
		// Ne capturer l'erreur qu'après le rollback de l'ordre et de sa preuve.
		if (confirmation ? confirmation.transactionSync(confirm) : confirm()) return submission;
		// Une écriture concurrente peut avoir gagné. Ne publier que son résultat.
		const winner = readPaperOrder(sql, intent, cycle, productId);
		return winner.ok && typeof winner.value !== "string"
			? winner.value
			: unknownSubmission();
	} catch {
		return confirmation
			? { status: "UNKNOWN", error: storageWorkflowError() }
			: unknownSubmission();
	}
};

/**
 * Effet de persisting pour les ordres paper. À exécuter dans transactionSync.
 * Un échec après la première écriture doit lever pour annuler la transaction.
 */
export const persistPaperOrderOutcome = (
	sql: SqlExecutor,
	artifacts: CycleArtifacts,
	machine: PersistedTradingMachine,
	productId?: ProductId,
	evidence?: Pick<PaperEvidenceStore, "complete">,
): Result<PaperSettlement | undefined, WorkflowError> => {
	const { cycleId, triggeredAt, clientOrderId, exchangeOrderId, outcome, lastError } = machine.context;
	const { order, execution } = artifacts;
	if (
		!order || cycleId !== artifacts.cycleId || triggeredAt !== artifacts.triggeredAt ||
		clientOrderId !== order.clientOrderId
	) return err(storageWorkflowError(false));

	const stored = readPaperOrder(sql, order, artifacts, productId);
	if (!stored.ok) return err(storageWorkflowError());
	let settlement: PaperSettlement | undefined;
	if (outcome === "ORDER_CONFIRMED") {
		const fill = execution?.fill;
		if (
			typeof stored.value === "string" ||
			stored.value.exchangeOrderId !== exchangeOrderId ||
			exchangeOrderId !== execution?.exchangeOrderId ||
			!fill ||
			stored.value.fill.fillId !== fill.fillId ||
			stored.value.fill.clientOrderId !== fill.clientOrderId ||
			stored.value.fill.exchangeOrderId !== fill.exchangeOrderId ||
			stored.value.fill.executedAt !== fill.executedAt ||
			stored.value.fill.quantity !== fill.quantity ||
			stored.value.fill.price !== fill.price ||
			stored.value.fill.fee !== fill.fee
		) return err(storageWorkflowError(false));
		settlement = { portfolio: stored.value.portfolio, lastTradeAt: triggeredAt };
	} else if (
		outcome !== "ORDER_REJECTED" ||
		exchangeOrderId !== null || execution !== undefined ||
		(stored.value !== "INTENT_PERSISTED" && stored.value !== "REJECTED")
	) return err(storageWorkflowError(false));

	// Le dernier checkpoint du risque ou du fill précède toujours persisting.
	// Ne jamais remplacer les faits ni l'heure d'un cycle déjà finalisé.
	const cycle = sql<{ outcome: string; completed_at: number | null }>`
		SELECT outcome, completed_at FROM dodash_cycles
		WHERE cycle_id = ${cycleId} AND triggered_at = ${triggeredAt}
			AND product_id IS ${productId ?? null}
			AND artifacts_json = ${JSON.stringify(artifacts)}
	`.at(0);
	if (!cycle || cycle.outcome !== (cycle.completed_at === null ? "RUNNING" : outcome)) {
		return err(storageWorkflowError(false));
	}

	const now = Date.now();
	if (stored.value === "INTENT_PERSISTED") {
		const rejected = sql<{ client_order_id: string }>`
			UPDATE dodash_orders SET status = 'REJECTED', updated_at = ${now}
			WHERE client_order_id = ${clientOrderId} AND cycle_id = ${cycleId}
				AND product_id IS ${productId ?? null}
				AND intent_json = ${JSON.stringify(order)} AND status = 'INTENT_PERSISTED'
				AND exchange_order_id IS NULL AND execution_json IS NULL
			RETURNING client_order_id
		`;
		if (rejected[0]?.client_order_id !== clientOrderId) throw new Error("PERSISTENCE_FAILURE");
	}
	if (cycle.completed_at === null) {
		const completed = sql<{ cycle_id: string }>`
			UPDATE dodash_cycles SET completed_at = ${now}, phase = ${machine.value},
				outcome = ${outcome}, error_json = ${lastError === null ? null : JSON.stringify(lastError)},
				updated_at = ${now}
			WHERE cycle_id = ${cycleId} AND outcome = 'RUNNING' AND completed_at IS NULL
			RETURNING cycle_id
		`;
		if (completed[0]?.cycle_id !== cycleId) throw new Error("PERSISTENCE_FAILURE");
		evidence?.complete(cycleId, outcome, now);
	}
	return ok(settlement);
};
