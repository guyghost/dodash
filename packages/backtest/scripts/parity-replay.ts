import { createProductId, TIMEFRAME_MILLISECONDS } from "@dodash/domain";
import type { IndicatorSnapshot } from "@dodash/indicators-prolog";
import {
	ABC_PROTOCOL,
	type CycleOutcome,
	multiProductPortfolioMachine,
	type PaperMarketMode,
	type ParityRow,
	type PassiveProtectionMode,
	type PassiveReservation,
	type ReplayDailyRiskMode,
	type ReplayPriorStopMode,
	resolveDailyRiskWindow,
	resolvePaperAbcEconomic,
	resolvePassiveReservation,
	selectPaperLeaderIndicators,
} from "@dodash/models";
import { createActor } from "xstate";
import type { PaperAbcOmission } from "../src/paper-abc-economic.js";
import { replayBacktest, type PaperReplayDiagnostic } from "../src/replay.js";
import { loadParityInput, type ParityRun } from "./parity-input.js";

// A completed slot is the replay's waiting checkpoint. Match the publication
// against the slot that actually held the gate, not a precalculated snapshot.
function publishedLeader(
	row: Pick<ParityRow, "productId" | "closeAt" | "admission" | "dueAt">,
	indicators: IndicatorSnapshot | null,
	slotClose: number,
	intervalMs: number,
) {
	const outcome: CycleOutcome =
		row.dueAt !== null
			? "ORDER_PENDING"
			: row.admission === "REJECTED"
				? "RISK_REJECTED"
				: row.admission === "APPROVED"
					? "ORDER_CONFIRMED"
					: "NO_ACTION";
	return selectPaperLeaderIndicators(
		{
			previousIndicators: indicators,
			lastCycle: {
				cycleId: `${row.productId}:${row.closeAt}`,
				triggeredAt: row.closeAt + 1,
				outcome,
			},
			machine: {
				value: "waiting",
				context: {
					cycleId: `BTC-USD:${slotClose}`,
					triggeredAt: slotClose + 1,
					outcome,
					indicatorsId: indicators?.snapshotId ?? null,
					lastDecisionCandleClosedAt: slotClose,
				},
			},
		},
		intervalMs,
	);
}

/** One independent replay stack per pocket. Only the owner of the current
 * (close, product) slot may settle, propose risk and publish its book. */
export async function runReplay(
	input: ParityRun,
	marketMode: PaperMarketMode = "NEXT_OPEN",
	passiveAnchor: PassiveProtectionMode = "FILL_PRICE",
	dailyRiskMode: ReplayDailyRiskMode = "CURRENT_CLOSE",
	priorStopMode: ReplayPriorStopMode = "EVALUATE_ALWAYS",
): Promise<ParityRow[]> {
	return mirror(input, marketMode, passiveAnchor, dailyRiskMode, priorStopMode);
}

/** Fixed December archive only. Never accept caller-supplied candles or policy overrides. */
export async function replayAbcEconomic(
	arm: "A" | "B" | "C",
	configHash: string,
) {
	if (resolvePaperAbcEconomic(arm, configHash) === "INVALID")
		throw Error("INVALID_ABC");
	const input = await loadParityInput("PORTFOLIO");
	if (input.configHash !== ABC_PROTOCOL.arms.A.configHash)
		throw Error("INVALID_A0");
	const omitted: PaperAbcOmission[] = [];
	const rows = await mirror(
		input,
		"PAPER_WAKE",
		"SETTLEMENT_CLOSE",
		"PREVIOUS_MARK",
		"STOP_FIRST",
		{
			arm,
			configHash,
			record: (omission) => omitted.push(omission),
		},
	);
	return { input, rows, omitted };
}

async function mirror(
	input: ParityRun,
	marketMode: PaperMarketMode,
	passiveAnchor: PassiveProtectionMode,
	dailyRiskMode: ReplayDailyRiskMode,
	priorStopMode: ReplayPriorStopMode,
	abc?: PaperReplayDiagnostic["abc"],
): Promise<ParityRow[]> {
	const { products, warmup, candles, snapshots, intervalMs } = input;
	const grid = candles[products[0] ?? ""];
	if (
		!grid ||
		grid.length <= warmup ||
		new Set(products).size !== products.length ||
		products.some(
			(id) =>
				candles[id]?.length !== grid.length ||
				!snapshots[id] ||
				candles[id]?.some((c, i) => c.start !== grid[i]?.start),
		)
	) {
		throw new Error("INVALID_REPLAY_GRID");
	}
	const actor =
		input.scope === "PORTFOLIO"
			? createActor(multiProductPortfolioMachine, {
					input: { products, limits: input.portfolioRisk },
				}).start()
			: null;
	actor?.send({ type: "PORTFOLIO_STARTED" });
	const published: Record<number, IndicatorSnapshot> | null =
		actor && priorStopMode === "STOP_FIRST" ? {} : null;
	const rows: ParityRow[] = [];
	const openingEquities = new Map<string, number>();
	const waiters = new Map<number, () => void>();
	let stopped = false;
	try {
		if (actor && !actor.getSnapshot().matches("running"))
			throw new Error("INVALID_PORTFOLIO_INPUT");
		await Promise.all(
			products.map(async (id, rank) => {
				const product = createProductId(id);
				if (!product.ok) throw new Error("INVALID_PRODUCT");
				const series = candles[id]!;
				let reservation: PassiveReservation | null = null;
				let mark = 0;
				let closeAt = 0;
				const result = await replayBacktest(
					series,
					{
						runId: `parity:${id}`,
						agentId: "parity",
						productId: product.value,
						intervalMs,
						initialCapital: input.initialCapital,
						maxDecisionNotional: input.maxDecisionNotional,
						minNetQuantity: input.minNetQuantity,
						broker: input.broker,
						risk: input.risk,
						indicators: input.indicators,
						strategies: input.strategies,
						paperSignalPolicy: {
							...input.policy,
							...(id === "BTC-USD"
								? {}
								: {
										leaderIndicatorsByStart:
											published ?? input.leaderIndicatorsByStart,
									}),
						},
					},
					{ config: input.indicators, snapshots: snapshots[id]! },
					{
						paperDiagnostic: {
							...(abc ? { abc } : {}),
							priorStopMode,
							...(input.breakEvenDiagnostic
								? { breakEvenDiagnostic: input.breakEvenDiagnostic }
								: {}),
							...(input.breakoutDiagnostic
								? { breakoutDiagnostic: input.breakoutDiagnostic }
								: {}),
							dailyRiskMode,
							passiveAnchor,
							marketMode,
							warmup,
							async beforeStep(index) {
								const slot = (index - warmup) * products.length + rank;
								if (!stopped && rows.length !== slot) {
									await new Promise<void>((resume) =>
										waiters.set(slot, resume),
									);
								}
								if (stopped || rows.length !== slot)
									throw new Error("REPLAY_INTERRUPTED");
								// Roll all pockets from the last completed slot before the first admission.
								closeAt = series[index]!.start + intervalMs;
								if (
									actor &&
									rank === 0 &&
									(closeAt % TIMEFRAME_MILLISECONDS.ONE_DAY === 0 ||
										(dailyRiskMode === "PREVIOUS_MARK" && index === warmup))
								) {
									const { exposure } = actor.getSnapshot().context;
									for (const [offset, productId] of products.entries()) {
										let dailyPnl = 0;
										if (dailyRiskMode === "PREVIOUS_MARK") {
											const previous = rows[slot - products.length + offset];
											if (
												index !== warmup &&
												(previous?.productId !== productId ||
													previous.closeAt !== closeAt - intervalMs)
											)
												throw Error("INVALID_REPLAY_DAILY_RISK");
											const rolled = resolveDailyRiskWindow(
												null,
												closeAt + 1,
												previous?.equity ?? input.initialCapital,
											);
											openingEquities.set(
												productId,
												rolled.window.openingEquity,
											);
											dailyPnl = rolled.dailyPnl;
										}
										actor.send({
											type: "PRODUCT_EXPOSURE_REPORTED",
											productId,
											grossExposure: exposure[productId]!,
											dailyPnl,
										});
									}
								}
								mark = series[index]!.close;
								reservation = null;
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
									if (!reservation) throw new Error("INVALID_RESERVATION");
								}
								if (!actor) return null;
								// Settlement precedes risk: replace the old reservation with the
								// actual marked position and this pocket's updated UTC PnL.
								actor.send({
									type: "PRODUCT_EXPOSURE_REPORTED",
									productId: id,
									grossExposure: Math.abs(currentQuantity) * mark,
									dailyPnl,
								});
								actor.send({
									type: "RISK_PROPOSED",
									productId: id,
									proposedGrossExposure:
										reservation?.contribution ?? projectedNotional,
									positionChange: { currentQuantity, projectedQuantity },
								});
								const decision = actor.getSnapshot().context.lastDecision;
								if (
									!decision ||
									decision.productId !== id ||
									(!decision.approved && !decision.reasonCode)
								) {
									throw new Error("INVALID_PORTFOLIO_DECISION");
								}
								return decision.reasonCode;
							},
							commit(row, indicators) {
								if (
									actor &&
									dailyRiskMode === "PREVIOUS_MARK" &&
									(row.dailyOpening || openingEquities.has(id))
								) {
									if (
										!row.dailyOpening ||
										row.dailyOpening.openingEquity !== openingEquities.get(id)
									)
										throw Error("INVALID_REPLAY_DAILY_RISK");
									openingEquities.delete(id);
								}
								// Only a pending limit actually admitted by the replay reserves
								// exposure. A rejected proposal must not occupy the next slot.
								const held = row.dueAt === null ? null : reservation;
								if (row.dueAt !== null && !held)
									throw new Error("MISSING_RESERVATION");
								actor?.send({
									type: "PRODUCT_EXPOSURE_REPORTED",
									productId: id,
									dailyPnl: row.dailyPnl,
									grossExposure:
										held?.contribution ?? Math.abs(row.positionQuantity) * mark,
								});
								const context = actor?.getSnapshot().context;
								const grossExposure = context
									? context.products.reduce(
											(sum, productId) => sum + context.exposure[productId]!,
											0,
										)
									: null;
								rows.push({
									...row,
									reservation: held?.additional ?? 0,
									grossExposure,
								});
								if (published && id === "BTC-USD") {
									const leader = publishedLeader(
										row,
										indicators,
										closeAt,
										intervalMs,
									);
									if (leader) published[leader.candleClosedAt] = leader;
								}
								waiters.get(rows.length)?.();
								waiters.delete(rows.length);
							},
						},
					},
				);
				if (!result.ok)
					throw new Error(`${id}: ${JSON.stringify(result.error)}`);
			}),
		);
		if (rows.length !== (grid.length - warmup) * products.length)
			throw new Error("INCOMPLETE_REPLAY");
		return rows;
	} finally {
		stopped = true;
		for (const resume of waiters.values()) resume();
		actor?.stop();
	}
}
