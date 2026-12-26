import { isDeepStrictEqual } from "node:util";
import {
	type Candle,
	createProductId,
	TIMEFRAME_MILLISECONDS,
	validateMarketDataIntegrity,
} from "@dodash/domain";
import type { IndicatorSnapshot } from "@dodash/indicators-prolog";
import {
	ABC_PROTOCOL,
	type ContinuousBatch,
	multiProductPortfolioMachine,
	type ParityRow,
	type ParitySettlement,
	type PassiveReservation,
	resolveDailyRiskWindow,
	resolvePassiveReservation,
	type StopSettlementState,
} from "@dodash/models";
import { createActor } from "xstate";
import type { PaperAbcBook, PaperAbcStep } from "../src/abc-book.types.js";
import type { DepthStepProof } from "../src/depth-replay.js";
import type { PaperAbcOmission } from "../src/paper-abc-economic.js";
import { type MarketRelayProof, relayPriorInput } from "../src/relay-replay.js";
import {
	createAutonomousReplay,
	type MarketWindowProof,
	type PaperAbcProductState,
	prepareDepthSales,
	prepareMarketRelaySales,
	prepareMarketWindowSales,
	prepareReconciledSol,
	prepareSettledSales,
	stepPaperAbcProduct,
} from "../src/replay.js";
import { abcConfig, strategies } from "./parity-config.js";
import { publishedLeader } from "./parity-leader.js";

export type { PaperAbcBook, PaperAbcStep } from "../src/abc-book.types.js";
export { abcConfig };

const { products, warmup, intervalMs, portfolioRisk, initialCapital } =
	abcConfig;
export type PaperAbcOperation = { product: string; id: string } & (
	| { kind: "ADMISSION"; order: NonNullable<ParityRow["order"]> }
	| { kind: "SETTLEMENT"; settlement: ParitySettlement }
);
function validSnapshot(
	s: IndicatorSnapshot | null | undefined,
	start: number,
): s is IndicatorSnapshot {
	return (
		!!s &&
		!!s.snapshotId &&
		s.candleClosedAt === start &&
		abcConfig.indicators.returnPeriods.every((period) =>
			Number.isFinite(s.periodicReturns?.[period]),
		) &&
		!Object.values(s).some((v) => typeof v === "number" && !Number.isFinite(v))
	);
}

/** P2.1z. The caller supplies only the ordered journal, never a restored book. */
export function createAutonomousAbcSession() {
	const { begin, book, publish } = createAutonomousReplay();
	return {
		book,
		publish,
		async candidate(batch: ContinuousBatch) {
			const { input, steps, complete } = await begin(batch);
			const result = await advanceBook(input, steps);
			if (result === "INVALID") throw Error("INVALID_STEP");
			const { next: book, decisions, operations, omitted: omissions } = result;
			return complete({ book, decisions, operations, omissions });
		},
	};
}

export async function stepPaperAbcBook(input: PaperAbcStep) {
	return advanceBook(input);
}

/** P2.1n only. Detach all inputs before hashing or awaiting any product. */
export async function stepReconciledAbcBook(input: PaperAbcStep) {
	try {
		const { previous, arm, closedBatch, indicators } = structuredClone(input);
		if (
			!previous ||
			arm !== "C" ||
			previous.arm !== "C" ||
			previous.revision !== 13
		)
			return "INVALID" as const;
		const encoded = JSON.stringify(previous);
		const stepSol = await prepareReconciledSol(encoded);
		if (!stepSol) return "INVALID" as const;
		const book: PaperAbcBook = JSON.parse(encoded);
		return advanceFlat(
			{ previous: book, arm, closedBatch, indicators },
			new Map([["SOL-USD", stepSol]]),
		);
	} catch {
		return "INVALID" as const;
	}
}

/** P2.1r only: the source reader supplies the authenticated terminal decision.
 * Detach before the first await. No control, halted branch or later revision. */
export async function stepSettledAbcBook(
	input: PaperAbcStep,
	state: StopSettlementState,
) {
	try {
		const { previous, arm, closedBatch, indicators } = structuredClone(input);
		if (arm !== "C" || previous?.arm !== "C" || previous.revision !== 16)
			return "INVALID" as const;
		const pair = [previous, structuredClone(state)];
		const encoded = JSON.stringify(pair);
		if (!isDeepStrictEqual(pair, JSON.parse(encoded)))
			return "INVALID" as const;
		const steps = await prepareSettledSales(encoded);
		if (!steps) return "INVALID" as const;
		return advanceFlat({ previous, arm, closedBatch, indicators }, steps);
	} catch {
		return "INVALID" as const;
	}
}

/** P2.1t: never take a corrected book as input. Without a sale the caller
 * uses stepPaperAbcBook directly, as it must for the following revision. */
export async function stepDepthSettledAbcBook(
	input: PaperAbcStep,
	proof: DepthStepProof,
) {
	try {
		const prepared = await prepareDepthSales(input, proof);
		if (!prepared) return "INVALID" as const;
		return await advanceBook(prepared.input, prepared.steps);
	} catch {
		return "INVALID" as const;
	}
}

/** P2.1u: original step 12 plus START…SETTLED; never accept a corrected input. */
export async function stepMarketWindowAbcBook(
	input: PaperAbcStep,
	proof: MarketWindowProof,
) {
	try {
		const prepared = await prepareMarketWindowSales(input, proof);
		if (!prepared) return "INVALID" as const;
		return await advanceBook(prepared.input, prepared.steps);
	} catch {
		return "INVALID" as const;
	}
}

/** P2.1v: a sale can affect only its next close, never an in-flight candidate. */
export async function stepMarketRelayAbcBook(
	input: PaperAbcStep,
	proof: MarketRelayProof,
) {
	try {
		const prepared = await prepareMarketRelaySales(input, proof);
		if (!prepared) return "INVALID" as const;
		if (prepared.prior) {
			const { parent, step } = prepared.prior;
			const result = await stepPaperAbcBook(
				await relayPriorInput(parent, step),
			);
			if (result === "INVALID") return "INVALID" as const;
			const { next: book, decisions, operations, omitted: omissions } = result;
			if (!isDeepStrictEqual({ book, decisions, operations, omissions }, step))
				return "INVALID" as const;
		}
		return await advanceBook(prepared.input, prepared.steps);
	} catch {
		return "INVALID" as const;
	}
}

type SaleSteps = ReadonlyMap<string, typeof stepPaperAbcProduct>;
function advanceFlat(
	input: PaperAbcStep & { previous: PaperAbcBook },
	steps: SaleSteps,
) {
	for (const id of products) {
		const prior = input.previous.candles[id]!.at(-1)!;
		const bar = input.closedBatch[id]?.[0];
		if (
			!bar ||
			bar.start !== input.previous.closeAt ||
			bar.volume !== prior.volume ||
			![bar.open, bar.high, bar.low, bar.close].every(
				(value) => value === prior.close,
			)
		)
			return "INVALID" as const;
	}
	return advanceBook(input, steps);
}

/** Only the first batch supplies warmup. Each later call appends one observation.
 * A disposable actor restores the running gate from its sufficient statistics:
 * exposure (including pending limits) and the last published PnL of each pocket.
 * Neither the previous proposal nor its verdict is used for the next admission. */
async function advanceBook(
	{ previous, arm, closedBatch, indicators }: PaperAbcStep,
	saleSteps?: SaleSteps,
) {
	const actor = createActor(multiProductPortfolioMachine, {
		input: { products, limits: portfolioRisk },
	}).start();
	try {
		if (
			!Object.hasOwn(ABC_PROTOCOL.arms, arm) ||
			Object.keys(closedBatch).length !== products.length ||
			Object.keys(indicators).length !== products.length
		)
			return "INVALID";
		const { configHash } = ABC_PROTOCOL.arms[arm];
		const start = closedBatch["BTC-USD"]!.at(-1)!.start;
		const closeAt = start + intervalMs;
		if (
			!Number.isSafeInteger(closeAt) ||
			start % intervalMs !== 0 ||
			(previous !== null &&
				(previous.version !== 1 ||
					previous.arm !== arm ||
					previous.configHash !== configHash ||
					previous.closeAt !== start ||
					!Number.isSafeInteger(previous.revision) ||
					previous.revision < 1))
		)
			return "INVALID";
		const revision = (previous?.revision ?? 0) + 1;
		const opening = !previous || closeAt % TIMEFRAME_MILLISECONDS.ONE_DAY === 0;
		actor.send({ type: "PORTFOLIO_STARTED" });
		if (!actor.getSnapshot().matches("running")) return "INVALID";
		const report = (
			productId: string,
			grossExposure: number,
			dailyPnl: number,
		) => {
			if (
				!Number.isFinite(grossExposure) ||
				grossExposure < 0 ||
				!Number.isFinite(dailyPnl)
			)
				throw Error("INVALID");
			actor.send({
				type: "PRODUCT_EXPOSURE_REPORTED",
				productId,
				grossExposure,
				dailyPnl,
			});
		};
		const candles: Record<string, readonly Candle[]> = {};
		const pockets: Record<string, PaperAbcProductState> = {};
		const equity: Record<string, number> = {};
		const decisions: ParityRow[] = [];
		const omitted: PaperAbcOmission[] = [];
		const operations: PaperAbcOperation[] = [];
		const leaders: Record<number, IndicatorSnapshot> = {};
		// Roll every pocket before admitting BTC, never one product at a time.
		for (const id of products) {
			if (
				previous &&
				(previous.pockets[id]?.revision !== previous.revision ||
					!Number.isFinite(previous.equity[id]) ||
					previous.candles[id]?.length !== warmup)
			)
				return "INVALID";
			const dailyPnl = opening
				? resolveDailyRiskWindow(
						null,
						closeAt + 1,
						previous?.equity[id] ?? initialCapital,
					).dailyPnl
				: previous.pockets[id]!.lastDailyPnl;
			report(id, previous ? previous.exposure[id]! : 0, dailyPnl);
		}
		const registry = strategies(start);
		for (const [rank, id] of products.entries()) {
			const product = createProductId(id);
			const batch = closedBatch[id]!;
			const values = indicators[id]!;
			const current = values.at(-1);
			const prior = values.at(-2);
			if (
				!product.ok ||
				batch.length !== (previous ? 1 : warmup + 1) ||
				values.length !== batch.length ||
				batch.at(-1)?.start !== start ||
				!validSnapshot(current, start) ||
				(!previous &&
					(!validSnapshot(prior, start - intervalMs) ||
						values.slice(0, -2).some((v) => v !== null)))
			)
				return "INVALID";
			const window = previous
				? [...previous.candles[id]!.slice(1), ...batch]
				: batch;
			if (!validateMarketDataIntegrity(window, intervalMs, null).ok)
				return "INVALID";
			candles[id] = window.slice(-warmup);
			const mark = batch.at(-1)!.close;
			let reservation: PassiveReservation | null = null;
			const step = saleSteps?.get(id) ?? stepPaperAbcProduct;
			const result = await step(
				previous?.pockets[id] ?? null,
				window,
				{
					...abcConfig,
					runId: `parity:${id}`,
					agentId: "parity",
					productId: product.value,
					strategies: registry,
					paperSignalPolicy: {
						...abcConfig.policy,
						...(rank === 0 ? {} : { leaderIndicatorsByStart: leaders }),
					},
				},
				current,
				{
					warmup,
					marketMode: "PAPER_WAKE",
					passiveAnchor: "SETTLEMENT_CLOSE",
					dailyRiskMode: "PREVIOUS_MARK",
					priorStopMode: "STOP_FIRST",
					abc: {
						arm,
						configHash,
						record: (omission) => omitted.push(omission),
					},
					async beforeStep(index) {
						if (index !== warmup + revision - 1) throw Error("INVALID");
					},
					propose(order, currentQuantity, dailyPnl, projectedNotional) {
						const projectedQuantity =
							currentQuantity +
							(order.side === "BUY" ? order.quantity : -order.quantity);
						if (order.type === "LIMIT") {
							reservation = resolvePassiveReservation({
								currentQuantity,
								projectedQuantity,
								mark,
								limitPrice: order.limitPrice!,
							});
							if (!reservation) throw Error("INVALID");
						}
						report(id, Math.abs(currentQuantity) * mark, dailyPnl);
						actor.send({
							type: "RISK_PROPOSED",
							productId: id,
							proposedGrossExposure:
								reservation?.contribution ?? projectedNotional,
							positionChange: { currentQuantity, projectedQuantity },
						});
						const verdict = actor.getSnapshot().context.lastDecision;
						if (
							!verdict ||
							verdict.productId !== id ||
							(!verdict.approved && !verdict.reasonCode)
						)
							throw Error("INVALID");
						return verdict.reasonCode;
					},
					commit(row, evaluated) {
						if (
							row.productId !== id ||
							row.closeAt !== closeAt ||
							decisions.length !== rank ||
							(opening
								? row.dailyOpening?.openingEquity !==
									(previous?.equity[id] ?? initialCapital)
								: row.dailyOpening !== undefined)
						)
							throw Error("INVALID");
						const held = row.dueAt !== null ? reservation : null;
						if (row.dueAt !== null && !held) throw Error("INVALID");
						report(
							id,
							held?.contribution ?? Math.abs(row.positionQuantity) * mark,
							row.dailyPnl,
						);
						const { exposure } = actor.getSnapshot().context;
						const grossExposure = products.reduce(
							(sum, key) => sum + exposure[key]!,
							0,
						);
						decisions.push({
							...row,
							reservation: held?.additional ?? 0,
							grossExposure,
						});
						equity[id] = row.equity;
						if (rank === 0) {
							const leader = publishedLeader(
								row,
								evaluated,
								closeAt,
								intervalMs,
							);
							if (leader) leaders[leader.candleClosedAt] = leader;
						}
						// Storage prefixes these business identities with run, arm and product.
						for (const settlement of row.settlements)
							operations.push({
								product: id,
								id: `settle:${settlement.clientOrderId}`,
								kind: "SETTLEMENT",
								settlement,
							});
						if (row.order && row.admission === "APPROVED")
							operations.push({
								product: id,
								id: `order:${row.order.clientOrderId}`,
								kind: "ADMISSION",
								order: row.order,
							});
					},
				},
				prior ?? undefined,
			);
			if (
				!result.ok ||
				result.value.revision !== revision ||
				result.value.closeAt !== closeAt ||
				decisions.length !== rank + 1
			)
				return "INVALID";
			pockets[id] = result.value;
		}
		const next: PaperAbcBook = {
			version: 1,
			arm,
			configHash,
			revision,
			closeAt,
			candles,
			pockets,
			equity,
			exposure: actor.getSnapshot().context.exposure,
		};
		return { next, decisions, operations, omitted };
	} catch {
		return "INVALID";
	} finally {
		actor.stop();
	}
}
