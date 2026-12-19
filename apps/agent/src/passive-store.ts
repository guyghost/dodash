import {
	type Candle,
	createClientOrderId,
	err,
	type OrderIntent,
	ok,
	type ProductId,
	type Result,
} from "@dodash/domain";
import {
	type PaperPositionProtection,
	type PassiveAdmissionInput,
	type PassiveControl,
	paperPassiveRuntimeMachine,
	resolveEffectivePaperProtectionOptions,
	resolveEffectivePaperProtectionRisk,
	resolvePaperPositionProtection,
	resolvePassiveAdmission,
	resolvePassiveReservation,
	verifyPassiveSettlement,
	type WorkflowError,
} from "@dodash/models";
import {
	executePaperOrder,
	type PaperPortfolio,
} from "@dodash/paper-execution";
import { initialTransition, transition } from "xstate";
import type { AgentConfiguration } from "./configuration.js";
import type { PaperEvidenceStore } from "./paper-cycle-evidence.js";
import { paperRejectionError, type SqlExecutor } from "./paper-order-store.js";
import type { CycleArtifacts, OrderSubmission } from "./types.js";
import { storageWorkflowError } from "./workflow-errors.js";

type SettlementNotice = {
	cycleId: string;
	productId: string;
	triggeredAt: number;
	effectiveAt: number;
	completedAt: number;
	positionQuantity: number;
	outcome: "ORDER_CONFIRMED" | "ORDER_EXPIRED" | "CANCELLED";
};
type Book = {
	portfolio: PaperPortfolio;
	lastTradeAt: number;
	paperProtection: PaperPositionProtection | null;
	revision: number;
};
type Entry = {
	cycle_id: string;
	session_id: string;
	product_id: string;
	intent_json: string;
	admission_json: string;
	revision: number;
	status: string;
	slot: string | null;
	reduction_json: string | null;
	checkpoint: string;
};
type Observation = Candle & {
	productId: string;
	intervalMs: number;
	observationId: string;
};
type Confirmation = Extract<OrderSubmission, { status: "CONFIRMED" }>;
const reject = (reason: string): OrderSubmission => ({
	status: "REJECTED",
	error: paperRejectionError(reason),
});
const check = (rows: unknown[]) => {
	if (rows.length !== 1) throw new Error("PERSISTENCE_FAILURE");
};
function admissionOf(row: Entry): PassiveAdmissionInput {
	const input: PassiveAdmissionInput = JSON.parse(row.admission_json);
	const intent: OrderIntent = JSON.parse(row.intent_json);
	const o = input.order;
	if (
		input.cycleId !== row.cycle_id ||
		input.session !== row.session_id ||
		o.productId !== row.product_id ||
		intent.clientOrderId !== o.clientOrderId ||
		intent.productId !== o.productId ||
		intent.quantity !== o.quantity ||
		intent.side !== o.side ||
		intent.limitPrice !== o.limitPrice ||
		intent.decisionId !== input.decisionId ||
		intent.type !== "LIMIT" ||
		!resolvePassiveAdmission(input).ok
	)
		throw new Error("CONFLICTING_INTENT");
	return input;
}
function protection(
	c: AgentConfiguration,
	a: CycleArtifacts,
	p: PaperPortfolio,
	candle: Observation,
	at: number,
) {
	if (!p.positionQuantity) return null;
	const old = a.paperProtection;
	if (
		old &&
		old.side === (p.positionQuantity > 0 ? "LONG" : "SHORT") &&
		a.order?.side === (old.side === "LONG" ? "SELL" : "BUY")
	)
		return old;
	const options = resolveEffectivePaperProtectionOptions(c.strategyOptions);
	return resolvePaperPositionProtection(null, {
		positionQuantity: p.positionQuantity,
		averagePrice: p.averagePrice,
		enteredAt: at,
		// Les mèches antérieures au fill sont exclues par enteredAt.
		candles: [candle],
		timeframeMs: 300000,
		risk: resolveEffectivePaperProtectionRisk(
			300000,
			c.risk,
			c.strategyOptions,
		),
		...(options ? { options } : {}),
		...(a.indicators?.atr === undefined ? {} : { atr: a.indicators.atr }),
	});
}
/** Le registre est l'état durable de l'acteur. Aucune attente entre lecture et CAS. */
export class PassiveStore {
	constructor(
		private sql: SqlExecutor,
		private evidence: PaperEvidenceStore,
		private transactionSync: <T>(fn: () => T) => T,
		private onSettlement?: (notice: SettlementNotice) => void,
	) {}
	ensureSchema() {
		this
			.sql`CREATE TABLE IF NOT EXISTS dodash_passive_orders(cycle_id TEXT PRIMARY KEY,session_id TEXT NOT NULL,product_id TEXT NOT NULL,slot TEXT,client_id TEXT NOT NULL UNIQUE,intent_json TEXT NOT NULL,admission_json TEXT NOT NULL,checkpoint TEXT NOT NULL,revision INTEGER NOT NULL,status TEXT NOT NULL,reduction_json TEXT)`;
		this
			.sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_passive_active ON dodash_passive_orders(session_id,product_id) WHERE status='PENDING' OR reduction_json IS NOT NULL`;
		this
			.sql`CREATE TABLE IF NOT EXISTS dodash_passive_books(session_id TEXT NOT NULL,product_id TEXT NOT NULL,revision INTEGER NOT NULL,cycle_id TEXT,book_json TEXT,PRIMARY KEY(session_id,product_id))`;
	}
	private active(product: string) {
		return this
			.sql<Entry>`SELECT * FROM dodash_passive_orders WHERE session_id=${this.evidence.sessionId()} AND product_id=${product} AND (status='PENDING' OR reduction_json IS NOT NULL)`[0];
	}
	blocked() {
		return (
			!!this
				.sql`SELECT 1 FROM dodash_passive_orders WHERE status='PENDING' OR reduction_json IS NOT NULL LIMIT 1`
				.length ||
			!!this
				.sql`SELECT 1 FROM dodash_passive_books WHERE book_json IS NOT NULL LIMIT 1`
				.length
		);
	}
	prune(id: string) {
		this
			.sql`DELETE FROM dodash_passive_orders WHERE cycle_id=${id} AND status!='PENDING' AND reduction_json IS NULL AND NOT EXISTS(SELECT 1 FROM dodash_passive_books WHERE cycle_id=${id} AND book_json IS NOT NULL)`;
	}
	revision(product: string) {
		return (
			this.sql<{
				revision: number;
			}>`SELECT revision FROM dodash_passive_books WHERE session_id=${this.evidence.sessionId()} AND product_id=${product}`[0]
				?.revision ?? 0
		);
	}
	private advance(
		product: string,
		revision: number,
		cycle: string | null,
		book: Book | null,
	) {
		check(
			this
				.sql`INSERT INTO dodash_passive_books VALUES(${this.evidence.sessionId()},${product},${revision + 1},${cycle},${book ? JSON.stringify(book) : null}) ON CONFLICT(session_id,product_id) DO UPDATE SET revision=excluded.revision,cycle_id=excluded.cycle_id,book_json=excluded.book_json WHERE revision=${revision} AND book_json IS NULL RETURNING revision`,
		);
	}
	advanceMarket(intent: OrderIntent) {
		const product = intent.productId;
		const active = this.active(product);
		if (
			intent.type !== "MARKET" ||
			(active && active.reduction_json !== JSON.stringify(intent))
		)
			throw new Error("PENDING_ORDER_EXISTS");
		this.advance(product, this.revision(product), null, null);
	}
	applied(product: string, revision: number) {
		this
			.sql`UPDATE dodash_passive_books SET book_json=NULL WHERE session_id=${this.evidence.sessionId()} AND product_id=${product} AND revision=${revision}`;
	}
	latestBook(product: string): Book | null {
		const row = this.sql<{
			book_json: string;
			cycle_id: string;
			revision: number;
		}>`SELECT * FROM dodash_passive_books WHERE session_id=${this.evidence.sessionId()} AND product_id=${product} AND book_json IS NOT NULL`[0];
		if (!row) return null;
		const book: Book = JSON.parse(row.book_json);
		const receipt = this.sql<
			Entry & {
				execution_json: string;
				exchange_order_id: string;
				artifacts_json: string;
			}
		>`SELECT p.*,o.execution_json,o.exchange_order_id,c.artifacts_json FROM dodash_passive_orders p JOIN dodash_orders o ON o.client_order_id=p.client_id AND o.intent_json=p.intent_json AND o.cycle_id=p.cycle_id AND o.product_id IS p.slot JOIN dodash_cycles c ON c.cycle_id=p.cycle_id WHERE p.cycle_id=${row.cycle_id} AND p.session_id=${this.evidence.sessionId()} AND p.product_id=${product} AND p.status='CONFIRMED' AND o.status='CONFIRMED' AND c.outcome='ORDER_CONFIRMED'`[0];
		if (
			!receipt ||
			row.revision !== book.revision ||
			receipt.revision + 1 !== row.revision
		)
			throw new Error("INVALID_FILL_PROOF");
		const admission = admissionOf(receipt);
		const result: Confirmation = JSON.parse(receipt.execution_json);
		const a: CycleArtifacts = JSON.parse(receipt.artifacts_json);
		if (
			result.status !== "CONFIRMED" ||
			!result.fill ||
			result.fill.executedAt !== book.lastTradeAt ||
			result.exchangeOrderId !== receipt.exchange_order_id ||
			result.exchangeOrderId !== result.fill.exchangeOrderId ||
			JSON.stringify(a.execution?.fill) !== JSON.stringify(result.fill) ||
			JSON.stringify(a.paperProtection) !==
				JSON.stringify(book.paperProtection) ||
			!verifyPassiveSettlement({
				admission,
				expectedPortfolio: book.portfolio,
				proof: {
					...admission,
					productId: product,
					side: admission.order.side,
					fill: result.fill,
					portfolio: result.portfolio,
				},
			}).ok
		)
			throw new Error("INVALID_FILL_PROOF");
		return book;
	}
	contribution(product: string, quantity: number, mark: number) {
		const row = this.active(product);
		const o = row?.status === "PENDING" ? admissionOf(row).order : null;
		if (!o && quantity === 0) return 0;
		const r = resolvePassiveReservation({
			currentQuantity: quantity,
			projectedQuantity:
				quantity + (o ? (o.side === "BUY" ? o.quantity : -o.quantity) : 0),
			limitPrice: o?.limitPrice ?? mark,
			mark,
		});
		if (!r) throw new Error("INVALID_RESERVATION");
		return r.contribution;
	}
	pending(id: string, intent: OrderIntent) {
		const row = this
			.sql<Entry>`SELECT * FROM dodash_passive_orders WHERE cycle_id=${id} OR client_id=${intent.clientOrderId}`[0];
		if (!row) return false;
		if (
			row.cycle_id !== id ||
			row.session_id !== this.evidence.sessionId() ||
			row.intent_json !== JSON.stringify(intent)
		)
			throw new Error("CONFLICTING_INTENT");
		admissionOf(row);
		check(
			this
				.sql`SELECT 1 FROM dodash_orders WHERE cycle_id=${id} AND client_order_id=${intent.clientOrderId} AND product_id IS ${row.slot} AND intent_json=${row.intent_json} AND status=${row.status}`,
		);
		return true;
	}
	accept(
		a: CycleArtifacts,
		c: AgentConfiguration,
		portfolio: PaperPortfolio,
		availableExposure: number,
		canTrade: boolean,
		slot?: ProductId,
	): OrderSubmission {
		const o = a.order,
			last = a.market?.candles.at(-1),
			p = a.paperProtection;
		if (
			o?.type !== "LIMIT" ||
			o.limitPrice === null ||
			c.passiveExecution !== "NEXT_PRIMARY_CLOSE" ||
			c.executionMode !== "paper" ||
			a.passiveExecution !== c.passiveExecution ||
			o.productId !== c.productId ||
			(slot !== undefined && slot !== o.productId) ||
			!last ||
			a.market?.productId !== o.productId ||
			a.market.timeframe !== "FIVE_MINUTE" ||
			a.allocation?.decisionId !== o.decisionId ||
			a.allocation.outcome !== "ALLOCATED" ||
			JSON.stringify(a.allocation.orders[0]) !== JSON.stringify(o) ||
			a.execution
		)
			return reject("INVALID_ORDER");
		try {
			return this.transactionSync<OrderSubmission>(() => {
				const product = o.productId,
					id = a.cycleId,
					revision = this.revision(product),
					now = Date.now();
				const input: PassiveAdmissionInput = {
					cycleId: id,
					session: this.evidence.sessionId(),
					decisionId: o.decisionId,
					order: {
						clientOrderId: o.clientOrderId,
						productId: product,
						side: o.side,
						quantity: o.quantity,
						limitPrice: o.limitPrice ?? 0,
						decisionClose: last.start + 300000,
						intervalMs: 300000,
						priorStop: p
							? { side: p.side, stopLossPrice: p.stopLossPrice }
							: null,
					},
					portfolio,
					mark: last.close,
					makerFeeBps: c.broker.makerFeeBps ?? c.broker.feeBps,
					feeBps: c.broker.feeBps,
					slippageBps: c.broker.slippageBps,
					approved: a.risk?.status === "APPROVED",
					canTrade,
					allowShort: c.strategyOptions?.positionAware === true,
					availableExposure,
					pending: false,
				};
				if (this.pending(id, o)) {
					const original = this
						.sql<Entry>`SELECT * FROM dodash_passive_orders WHERE cycle_id=${id} AND checkpoint=${JSON.stringify(a)} AND slot IS ${slot ?? null}`[0];
					if (
						!original ||
						original.admission_json !==
							JSON.stringify({
								...input,
								availableExposure: admissionOf(original).availableExposure,
							})
					)
						throw new Error("CONFLICTING_INTENT");
					return { status: "LIMIT_ACCEPTED" };
				}
				if (
					a.triggeredAt >= input.order.decisionClose + input.order.intervalMs ||
					now >= input.order.decisionClose + input.order.intervalMs ||
					now < input.order.decisionClose
				)
					return reject("INVALID_TIME");
				input.pending = !!this.active(product) || !!this.latestBook(product);
				const admission = resolvePassiveAdmission(input);
				if (!admission.ok) return reject(admission.reason);
				const [actor] = initialTransition(paperPassiveRuntimeMachine, input);
				if (!actor.matches("pending")) throw new Error("INVALID_ORDER");
				check(
					this
						.sql`UPDATE dodash_orders SET status='PENDING',updated_at=${now} WHERE cycle_id=${id} AND client_order_id=${o.clientOrderId} AND product_id IS ${slot ?? null} AND intent_json=${JSON.stringify(o)} AND status='INTENT_PERSISTED' AND exchange_order_id IS NULL AND execution_json IS NULL RETURNING cycle_id`,
				);
				check(
					this
						.sql`UPDATE dodash_cycles SET phase='pending',outcome='ORDER_PENDING',updated_at=${now} WHERE cycle_id=${id} AND product_id IS ${slot ?? null} AND triggered_at=${a.triggeredAt} AND artifacts_json=${JSON.stringify(a)} AND completed_at IS NULL AND outcome='RUNNING' RETURNING cycle_id`,
				);
				this
					.sql`INSERT INTO dodash_passive_orders VALUES(${id},${input.session},${product},${slot ?? null},${o.clientOrderId},${JSON.stringify(o)},${JSON.stringify(input)},${JSON.stringify(a)},${revision},'PENDING',NULL)`;
				this.evidence.acceptLimit(id, input, now);
				return { status: "LIMIT_ACCEPTED" };
			});
		} catch {
			return { status: "UNKNOWN", error: storageWorkflowError() };
		}
	}
	reduction(product: string): OrderIntent | undefined {
		const row = this.active(product);
		return row?.reduction_json ? JSON.parse(row.reduction_json) : undefined;
	}
	finishReduction(product: string, id: string, outcome: string) {
		if (
			!["ORDER_CONFIRMED", "RISK_REJECTED", "ORDER_REJECTED"].includes(outcome)
		)
			return;
		const intent = this.reduction(product);
		if (!intent) return;
		this
			.sql`UPDATE dodash_passive_orders SET reduction_json=NULL WHERE session_id=${this.evidence.sessionId()} AND product_id=${product} AND reduction_json=${JSON.stringify(intent)} AND EXISTS(SELECT 1 FROM dodash_cycles WHERE cycle_id=${id} AND outcome=${outcome} AND completed_at IS NOT NULL AND json_extract(artifacts_json,'$.order.clientOrderId')=${intent.clientOrderId})`;
	}
	private notify(notices: SettlementNotice[]) {
		// Effet non comptable : une erreur d'observation après commit n'est pas un échec SQLite.
		for (const notice of notices) {
			try {
				this.onSettlement?.(notice);
			} catch {
				console.error("passive.telemetry_failed");
			}
		}
	}
	cancel(reason: PassiveControl, product?: string) {
		const notices: SettlementNotice[] = [];
		this.transactionSync(() => {
			for (const row of this
				.sql<Entry>`SELECT * FROM dodash_passive_orders WHERE session_id=${this.evidence.sessionId()} AND status='PENDING' AND (${product ?? null} IS NULL OR product_id=${product ?? null})`) {
				const [actor] = initialTransition(
					paperPassiveRuntimeMachine,
					admissionOf(row),
				);
				const [next] = transition(
					paperPassiveRuntimeMachine,
					actor,
					reason === "PERMISSION_REVOKED"
						? { type: reason }
						: { type: reason, canControl: true },
				);
				if (!next.matches("cancelled") || next.context.control !== reason)
					throw new Error("PERSISTENCE_FAILURE");
				notices.push(this.close(row, null, reason, null, null));
			}
		});
		this.notify(notices);
	}
	settle(
		a: CycleArtifacts,
		c: AgentConfiguration,
		portfolio: PaperPortfolio,
		evaluatedAt: number,
	): Result<"WAIT" | "READY", WorkflowError> {
		try {
			const notices: SettlementNotice[] = [];
			const result = this.transactionSync<
				Result<"WAIT" | "READY", WorkflowError>
			>(() => {
				const row = this.active(c.productId);
				if (row?.status !== "PENDING") return ok("READY");
				const input = admissionOf(row),
					o = input.order,
					m = a.market;
				if (
					c.passiveExecution !== "NEXT_PRIMARY_CLOSE" ||
					c.executionMode !== "paper" ||
					input.portfolio.cash !== portfolio.cash ||
					input.portfolio.positionQuantity !== portfolio.positionQuantity ||
					input.portfolio.averagePrice !== portfolio.averagePrice ||
					row.revision !== this.revision(row.product_id)
				)
					throw new Error("INVALID_RESERVATION");
				const candidates =
					m?.candles.filter((x) => x.start === o.decisionClose) ?? [];
				const candle =
					m && candidates[0]
						? {
								...candidates[0],
								productId: m.productId,
								intervalMs: m.timeframe === "FIVE_MINUTE" ? 300000 : 0,
								observationId: `${a.cycleId}:${m.source}:${o.decisionClose}`,
							}
						: null;
				const [pending] = initialTransition(paperPassiveRuntimeMachine, input);
				const [observed] = transition(paperPassiveRuntimeMachine, pending, {
					type: "CANDLE_OBSERVED",
					observedAt: evaluatedAt,
					observation:
						(m &&
							(m.productId !== o.productId || m.timeframe !== "FIVE_MINUTE")) ||
						candidates.length > 1
							? { kind: "AMBIGUOUS" }
							: candle
								? { kind: "UNIQUE", candle }
								: { kind: "MISSING" },
				});
				const decision = observed.context.resolution;
				if (decision?.kind === "WAIT") return ok("WAIT");
				if (!decision || decision.kind === "FAIL" || !candle) {
					const missing =
						decision?.kind === "FAIL" &&
						decision.reason === "MISSING_EXECUTION_CANDLE";
					return err({
						phase: "market-data",
						code: missing
							? "MISSING_EXECUTION_CANDLE"
							: "INVALID_EXECUTION_CANDLE",
						retryable: missing,
					});
				}
				if (decision.kind !== "FILL") {
					notices.push(this.close(row, candle, decision.reason, null, null));
					return ok("READY");
				}
				const intent: OrderIntent = JSON.parse(row.intent_json);
				const execution = executePaperOrder(
					input.portfolio,
					intent,
					decision.price,
					decision.effectiveAt,
					{
						makerFeeBps: input.makerFeeBps,
						feeBps: input.feeBps,
						slippageBps: input.slippageBps,
						allowShort: input.allowShort,
					},
				);
				if (!execution.ok) throw new Error("BROKER_REJECTED");
				const { trade, portfolio: after } = execution.value;
				const submission: Confirmation = {
					status: "CONFIRMED",
					exchangeOrderId: trade.fill.exchangeOrderId,
					portfolio: after,
					fill: trade.fill,
					realizedPnl: trade.closedQuantity > 0 ? trade.realizedPnl : null,
				};
				const [confirmed] = transition(paperPassiveRuntimeMachine, observed, {
					type: "FILL_CONFIRMED",
					proof: {
						session: row.session_id,
						cycleId: row.cycle_id,
						productId: row.product_id,
						side: intent.side,
						fill: trade.fill,
						portfolio: after,
					},
					expectedPortfolio: after,
				});
				if (!confirmed.matches("filled")) throw new Error("INVALID_FILL_PROOF");
				const book = {
					portfolio: after,
					lastTradeAt: decision.effectiveAt,
					paperProtection: protection(
						c,
						JSON.parse(row.checkpoint),
						after,
						candle,
						decision.effectiveAt,
					),
					revision: row.revision + 1,
				};
				if (after.positionQuantity !== 0 && !book.paperProtection)
					throw new Error("MISSING_PRIOR_STOP");
				notices.push(this.close(row, candle, null, submission, book));
				return ok("READY");
			});
			this.notify(notices);
			return result;
		} catch {
			return err(storageWorkflowError(false));
		}
	}
	private close(
		row: Entry,
		candle: Observation | null,
		reason: PassiveControl | "LIMIT_NOT_CROSSED" | "PRIOR_STOP" | null,
		submission: Confirmation | null,
		book: Book | null,
	): SettlementNotice {
		const input = admissionOf(row),
			o = input.order,
			now = Date.now(),
			id = row.cycle_id;
		const status = submission
			? "CONFIRMED"
			: reason === "LIMIT_NOT_CROSSED"
				? "EXPIRED"
				: "CANCELLED";
		const outcome = submission
			? "ORDER_CONFIRMED"
			: status === "EXPIRED"
				? "ORDER_EXPIRED"
				: "CANCELLED";
		let reduction: OrderIntent | null = null;
		if (reason === "PRIOR_STOP") {
			const decisionId = `prior-stop:${id}`;
			const key = createClientOrderId(o.clientOrderId, id, decisionId, 0);
			if (!key.ok) throw new Error("INVALID_ORDER");
			const parent: OrderIntent = JSON.parse(row.intent_json);
			reduction = {
				...parent,
				decisionId,
				clientOrderId: key.value,
				side: input.portfolio.positionQuantity > 0 ? "SELL" : "BUY",
				type: "MARKET",
				limitPrice: null,
				quantity: Math.abs(input.portfolio.positionQuantity),
			};
		}
		const artifacts: CycleArtifacts = JSON.parse(row.checkpoint);
		const result =
			book && submission
				? {
						...artifacts,
						paperProtection: book.paperProtection,
						execution: {
							exchangeOrderId: submission.exchangeOrderId,
							fill: submission.fill,
						},
					}
				: artifacts;
		check(
			this
				.sql`UPDATE dodash_passive_orders SET status=${status}, reduction_json=${reduction ? JSON.stringify(reduction) : null} WHERE cycle_id=${id} AND session_id=${input.session} AND status='PENDING' RETURNING cycle_id`,
		);
		check(
			this
				.sql`UPDATE dodash_orders SET status=${status},exchange_order_id=${submission?.exchangeOrderId ?? null},execution_json=${submission ? JSON.stringify(submission) : null},updated_at=${now} WHERE cycle_id=${id} AND product_id IS ${row.slot} AND client_order_id=${o.clientOrderId} AND status='PENDING' AND intent_json=${row.intent_json} AND execution_json IS NULL AND exchange_order_id IS NULL RETURNING cycle_id`,
		);
		check(
			this
				.sql`UPDATE dodash_cycles SET outcome=${outcome},phase='completed',artifacts_json=${JSON.stringify(result)},completed_at=${now},updated_at=${now} WHERE cycle_id=${id} AND product_id IS ${row.slot} AND triggered_at=${artifacts.triggeredAt} AND artifacts_json=${row.checkpoint} AND completed_at IS NULL AND outcome='ORDER_PENDING' RETURNING cycle_id`,
		);
		if (book) this.advance(row.product_id, row.revision, id, book);
		const effectiveAt = candle ? o.decisionClose + o.intervalMs : now;
		this.evidence.settleLimit(id, {
			outcome,
			reason,
			candle,
			effectiveAt,
			completedAt: now,
			revision: book?.revision ?? row.revision,
			...(submission ? { submission } : {}),
		});
		return {
			cycleId: id,
			productId: row.product_id,
			triggeredAt: artifacts.triggeredAt,
			effectiveAt,
			completedAt: now,
			outcome,
			positionQuantity: (book?.portfolio ?? input.portfolio).positionQuantity,
		};
	}
}
