import { createHash, randomUUID } from "node:crypto";
import { type Candle, TIMEFRAME_MILLISECONDS } from "@dodash/domain";
import {
	type PaperCycleEvidence,
	type PaperEvidenceAuthor,
	type PassiveAdmissionInput,
	type PassiveControl,
	reducePaperCycleEvidence,
} from "@dodash/models";
import type {
	AgentConfiguration,
	MultiProductAgentConfiguration,
} from "./configuration.js";
import type { SqlExecutor } from "./paper-order-store.js";
import type { CycleArtifacts, OrderSubmission } from "./types.js";

type Configuration = AgentConfiguration | MultiProductAgentConfiguration;
type Environment = {
	readonly CF_VERSION_METADATA?: { readonly id: string };
	readonly BUILD_SHA?: string;
};

export function paperAuthor(env: Environment): PaperEvidenceAuthor {
	const id = env.CF_VERSION_METADATA?.id;
	return {
		version:
			id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
				? id.toLowerCase()
				: null,
		sha:
			env.BUILD_SHA && /^[a-f0-9]{7,64}$/i.test(env.BUILD_SHA)
				? env.BUILD_SHA.toLowerCase()
				: null,
	};
}

// Ne jamais sérialiser l'environnement, les credentials ou l'état du portefeuille.
export function paperConfigurationDigest(c: Configuration): string | null {
	try {
		const facts = {
			schema: 1,
			convention: c.passiveExecution ?? "IMMEDIATE",
			timeframe: c.timeframe,
			intervalSeconds: c.intervalSeconds,
			products:
				"products" in c
					? c.products
					: [{ productId: c.productId, risk: c.risk }],
			portfolioRisk: "portfolioRisk" in c ? c.portfolioRisk : undefined,
			strategyIds: c.strategyIds,
			strategyOptions: c.strategyOptions,
			executionStyle: c.executionStyle,
			maxSpreadBps: c.maxSpreadBps,
			maxMarketStalenessMs: c.maxMarketStalenessMs,
			executionPriceMaxDivergenceBps: c.executionPriceMaxDivergenceBps,
			candleLimit: c.candleLimit,
			initialCapital: c.initialCapital,
			maxDecisionNotional: c.maxDecisionNotional,
			minNetQuantity: c.minNetQuantity,
			sizingPolicy: c.sizingPolicy,
			indicators: c.indicators,
			broker: c.broker,
		};
		const canonical = JSON.stringify(facts, (_key, value: unknown) =>
			value && typeof value === "object" && !Array.isArray(value)
				? Object.fromEntries(
						Object.entries(value).sort(([a], [b]) =>
							a < b ? -1 : a > b ? 1 : 0,
						),
					)
				: value,
		);
		return createHash("sha256").update(canonical).digest("hex");
	} catch {
		return null;
	}
}

type Session = { session_id: string; history: "RESET" | "TRUNCATED" };

/** Appelé dans la transaction synchrone de l'écriture métier correspondante. */
export class PaperEvidenceStore {
	private readonly author: PaperEvidenceAuthor;
	constructor(
		private readonly sql: SqlExecutor,
		private readonly agent: string,
		env: Environment = {},
	) {
		this.author = paperAuthor(env);
	}
	ensureSchema() {
		this.sql`CREATE TABLE IF NOT EXISTS dodash_paper_sessions (
 session_id TEXT PRIMARY KEY, active INTEGER NOT NULL, history TEXT NOT NULL, pruned INTEGER NOT NULL DEFAULT 0)`;
		this
			.sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_paper_active_session ON dodash_paper_sessions(active) WHERE active=1`;
		this.sql`CREATE TABLE IF NOT EXISTS dodash_paper_evidence (
 cycle_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, evidence_json TEXT NOT NULL)`;
	}
	rotateSession() {
		this.sql`UPDATE dodash_paper_sessions SET active=0 WHERE active=1`;
		this
			.sql`INSERT INTO dodash_paper_sessions(session_id,active,history) VALUES(${randomUUID()},1,'RESET')`;
	}
	sessionId(): string {
		return this.session().session_id;
	}
	private session(): Session {
		const existing = this
			.sql<Session>`SELECT session_id,history FROM dodash_paper_sessions WHERE active=1`.at(
			0,
		);
		if (existing) return existing;
		const session_id = randomUUID();
		this
			.sql`INSERT INTO dodash_paper_sessions(session_id,active,history) VALUES(${session_id},1,'TRUNCATED')`;
		return { session_id, history: "TRUNCATED" };
	}
	private read(cycleId: string): PaperCycleEvidence | null {
		const row = this.sql<{
			evidence_json: string;
		}>`SELECT evidence_json FROM dodash_paper_evidence WHERE cycle_id=${cycleId}`.at(
			0,
		);
		return row ? JSON.parse(row.evidence_json) : null;
	}
	private write(e: PaperCycleEvidence) {
		const id = e.origin.cycleId;
		const row = this.sql<{
			cycle_id: string;
		}>`INSERT INTO dodash_paper_evidence(cycle_id,session_id,evidence_json)
 VALUES(${id},${e.origin.session},${JSON.stringify(e)}) ON CONFLICT(cycle_id) DO UPDATE SET evidence_json=excluded.evidence_json
 WHERE dodash_paper_evidence.session_id=excluded.session_id RETURNING cycle_id`.at(
			0,
		);
		if (row?.cycle_id !== id) throw new Error("PERSISTENCE_FAILURE");
	}
	checkpoint(
		a: CycleArtifacts,
		c: Configuration,
		positionBefore: number,
		productId?: string,
	) {
		if (c.executionMode !== "paper") return;
		const product = productId ?? ("productId" in c ? c.productId : null);
		if (!product) throw new Error("PERSISTENCE_FAILURE");
		const previous = this.read(a.cycleId);
		let current = previous;
		if (!current) {
			// Ne jamais attribuer une origine à une ligne créée avant la migration.
			if (
				this.sql`SELECT cycle_id FROM dodash_cycles WHERE cycle_id=${a.cycleId}`
					.length
			)
				return;
			const session = this.session();
			current = reducePaperCycleEvidence(null, {
				type: "CYCLE_STARTED",
				origin: {
					agent: this.agent,
					session: session.session_id,
					history: session.history,
					productId: product,
					cycleId: a.cycleId,
					at: a.triggeredAt,
					author: this.author,
					configuration: paperConfigurationDigest(c),
					convention: c.passiveExecution ?? "IMMEDIATE",
				},
			});
		}
		if (
			current.origin.productId !== product ||
			current.origin.at !== a.triggeredAt
		)
			current = { ...current, state: "conflict" };
		// L'allocation fige la protection avant toute soumission. Le checkpoint du fill
		// peut déjà porter une nouvelle protection ; il ne doit jamais servir de source.
		if (!a.execution && (a.allocation || a.order) && !current.fill) {
			const { market, order, paperProtection: p } = a;
			const intervalMs = TIMEFRAME_MILLISECONDS[c.timeframe];
			const last = market?.candles.at(-1);
			const decisionClose =
				last &&
				market?.timeframe === c.timeframe &&
				market.productId === product
					? last.start + intervalMs
					: null;
			const stop =
				positionBefore === 0
					? null
					: p &&
							p.side === (positionBefore > 0 ? "LONG" : "SHORT") &&
							p.stopLossPrice > 0 &&
							Number.isFinite(p.stopLossPrice)
						? { side: p.side, stopLossPrice: p.stopLossPrice }
						: undefined;
			current = reducePaperCycleEvidence(current, {
				type: "DECISION_RECORDED",
				decision: {
					// La relecture d'une décision existante ne change pas son auteur.
					author: current.decision?.author ?? this.author,
					positionBefore,
					decisionClose,
					intervalMs,
					makerFeeBps: c.broker.makerFeeBps ?? c.broker.feeBps,
					feeBps: c.broker.feeBps,
					slippageBps: c.broker.slippageBps,
					...(stop === undefined ? {} : { priorStop: stop }),
					order: order
						? {
								clientOrderId: order.clientOrderId,
								type: order.type,
								side: order.side,
								quantity: order.quantity,
								limitPrice: order.limitPrice,
							}
						: null,
				},
			});
		}
		if (previous !== current) this.write(current);
	}
	acceptLimit(
		cycleId: string,
		admission: PassiveAdmissionInput,
		acceptedAt: number,
	): void {
		const current = this.read(cycleId);
		if (!current) throw new Error("PERSISTENCE_FAILURE");
		const updated = reducePaperCycleEvidence(current, {
			type: "LIMIT_ACCEPTED",
			admission,
			author: current.acceptance?.author ?? this.author,
			acceptedAt,
		});
		if (updated.state === "conflict") throw new Error("PERSISTENCE_FAILURE");
		if (current !== updated) this.write(updated);
	}
	settleLimit(
		cycleId: string,
		settlement: {
			outcome: "ORDER_CONFIRMED" | "ORDER_EXPIRED" | "CANCELLED";
			reason: "LIMIT_NOT_CROSSED" | "PRIOR_STOP" | PassiveControl | null;
			candle:
				| (Candle & {
						productId: string;
						intervalMs: number;
						observationId: string;
				  })
				| null;
			effectiveAt: number;
			completedAt: number;
			revision: number;
			submission?: Extract<OrderSubmission, { status: "CONFIRMED" }>;
		},
	): void {
		const current = this.read(cycleId);
		if (!current) throw new Error("PERSISTENCE_FAILURE");
		const author = current.settlement?.author ?? this.author;
		const {
			outcome,
			reason,
			candle,
			effectiveAt,
			completedAt,
			revision,
			submission,
		} = settlement;
		const updated = reducePaperCycleEvidence(current, {
			type: "LIMIT_SETTLED",
			settlement: { author, reason, candle, effectiveAt, revision },
			completion: { author, outcome, completedAt },
			...(submission ? { fill: this.confirmation(submission, author) } : {}),
		});
		if (updated.state === "conflict") throw new Error("PERSISTENCE_FAILURE");
		if (current !== updated) this.write(updated);
	}
	private confirmation(
		submission: Extract<OrderSubmission, { status: "CONFIRMED" }>,
		author: PaperEvidenceAuthor,
	) {
		const f = submission.fill;
		if (!f) throw new Error("PERSISTENCE_FAILURE");
		return {
			author,
			clientOrderId: f.clientOrderId,
			fillId: f.fillId,
			exchangeOrderId: f.exchangeOrderId,
			quantity: f.quantity,
			price: f.price,
			fee: f.fee,
			executedAt: f.executedAt,
			positionAfter: submission.portfolio.positionQuantity,
			realizedPnl: submission.realizedPnl ?? null,
		};
	}
	fill(
		cycleId: string,
		submission: Extract<OrderSubmission, { status: "CONFIRMED" }>,
	) {
		const current = this.read(cycleId);
		if (!current) return;
		const updated = reducePaperCycleEvidence(current, {
			type: "FILL_RECORDED",
			fill: this.confirmation(submission, this.author),
		});
		if (current !== updated) this.write(updated);
	}
	complete(cycleId: string, outcome: string, completedAt: number) {
		if (outcome === "ORDER_PENDING") return;
		const current = this.read(cycleId);
		if (!current || current.completion?.outcome === outcome) return;
		this.write(
			reducePaperCycleEvidence(current, {
				type: "CYCLE_COMPLETED",
				completion: { author: this.author, outcome, completedAt },
			}),
		);
	}
	prune(cycleId: string) {
		// DELETE ... RETURNING du parent : aucune recherche globale à chaque NO_ACTION.
		const [removed] = this.sql<{ session_id: string }>`
			DELETE FROM dodash_paper_evidence WHERE cycle_id=${cycleId}
			AND NOT EXISTS (SELECT 1 FROM dodash_cycles WHERE cycle_id=${cycleId})
			RETURNING session_id`;
		if (removed)
			this.sql`
			UPDATE dodash_paper_sessions SET pruned=1
			WHERE session_id=${removed.session_id} AND pruned=0`;
	}
}
