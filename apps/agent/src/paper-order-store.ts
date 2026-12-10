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
import type { AgentConfiguration } from "./configuration.js";
import type { OrderSubmission } from "./types.js";
import { executionWorkflowError } from "./workflow-errors.js";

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

const parseJson = <T>(raw: string): T | null => {
	try {
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
};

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

export const reconcilePaperOrder = async (
	sql: SqlExecutor,
	intent: OrderIntent,
	productId?: ProductId,
): Promise<Result<OrderSubmission, WorkflowError>> => {
	try {
		const row =
			productId === undefined
				? sql<{ status: string; execution_json: string | null }>`
            SELECT status, execution_json FROM dodash_orders
            WHERE client_order_id = ${intent.clientOrderId}
            LIMIT 1
          `.at(0)
				: sql<{ status: string; execution_json: string | null }>`
            SELECT status, execution_json FROM dodash_orders
            WHERE client_order_id = ${intent.clientOrderId}
              AND product_id = ${productId}
            LIMIT 1
          `.at(0);
		if (row?.status === "CONFIRMED" && row.execution_json !== null) {
			const submission = parseJson<OrderSubmission>(row.execution_json);
			if (submission !== null && submission.status === "CONFIRMED") {
				return ok(submission);
			}
		}
		return ok({
			status: "REJECTED",
			error: executionWorkflowError("ORDER_REJECTED", false),
		});
	} catch {
		return err({
			phase: "reconciliation",
			code: "RECONCILIATION_FAILURE",
			retryable: true,
		});
	}
};

export const submitPaperOrder = async (
	sql: SqlExecutor,
	intent: OrderIntent,
	marketPrice: number,
	portfolio: PaperPortfolio,
	executedAt: number,
	configuration: AgentConfiguration,
	productId?: ProductId,
): Promise<OrderSubmission> => {
	const reconciled = await reconcilePaperOrder(sql, intent, productId);
	if (reconciled.ok && reconciled.value.status === "CONFIRMED") {
		return reconciled.value;
	}

	const allowPaperShort =
		configuration.executionMode === "paper" &&
		configuration.strategyOptions?.positionAware === true;
	const execution = executePaperOrder(
		portfolio,
		intent,
		marketPrice,
		executedAt,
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
		const now = Date.now();
		if (productId === undefined) {
			sql`
        UPDATE dodash_orders SET
          status = 'CONFIRMED',
          exchange_order_id = ${submission.exchangeOrderId},
          execution_json = ${JSON.stringify(submission)},
          updated_at = ${now}
        WHERE client_order_id = ${intent.clientOrderId}
      `;
		} else {
			sql`
        UPDATE dodash_orders SET
          status = 'CONFIRMED',
          exchange_order_id = ${submission.exchangeOrderId},
          execution_json = ${JSON.stringify(submission)},
          updated_at = ${now}
        WHERE client_order_id = ${intent.clientOrderId}
          AND product_id = ${productId}
      `;
		}
		return submission;
	} catch {
		return {
			status: "UNKNOWN",
			error: executionWorkflowError("ORDER_OUTCOME_UNKNOWN", true),
		};
	}
};
