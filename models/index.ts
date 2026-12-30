export {
	AI_MAX_IMAGES,
	AI_MAX_QUESTIONS,
	AI_MAX_RETRIES,
	type AiAnswer,
	type AiDecisionRequest,
	type AiDecisionResult,
	type AiErrorCode,
	type AiImage,
	type AiParsedDecision,
	type AiProvider,
	type AiQuestion,
	type AiState,
	type ClefDecisionResponse,
	type ClefQuestionSpec,
	isRetryableAiErrorCode,
	mapClefQuestions,
	mapOpenAiQuestions,
	type OpenAiDecisionQuestionSpec,
	type OpenAiDecisionResponse,
	parseClefAnswers,
	parseOpenAiAnswers,
	validateAiDecisionRequest,
} from "./ai-decision-worker.js";
export { aiDecisionWorkerMachine } from "./ai-decision-worker.machine.js";
export type {
	AiDecisionWorkerContext,
	AiDecisionWorkerEvent,
} from "./ai-decision-worker.types.js";
export {
	AI_TREND_THRESHOLD_K,
	type AiTrendBias,
	type AiTrendSignal,
	applyTrendModulation,
	buildRetrospectiveTrendState,
	composeTrendFromBatteryV2,
	computeTrendCalibration,
	dedupeTrendSignals,
	evaluateTrendSignal,
	type ModulableSignal,
	resolveTrendThresholdBps,
	resolveVolScaledOutcome,
	type TrendBatteryOutcome,
	type TrendCalibrationBin,
	type TrendCalibrationReport,
	type TrendCalibrationSample,
	type TrendCandleInput,
	type TrendInactivityReason,
	type TrendModulation,
	type TrendOutcome,
	type TrendPolicy,
	type TrendPolicyValidation,
	type TrendStateBuild,
	validateTrendPolicy,
} from "./ai-trend-signal.js";
export {
	CALENDAR_365_MS,
	compareSharpeProjections,
	projectSharpe,
	sharpeConventionsEqual,
} from "./backtest-annualization.js";
export type {
	SharpeComparisonResult,
	SharpeConvention,
	SharpeEquityPoint,
	SharpeErrorCode,
	SharpeProjection,
} from "./backtest-annualization.js";
export {
	extractBacktestDiagnosticSamples,
	summarizeBacktestDiagnostics,
} from "./backtest-diagnostics.js";
export type {
	AllocationDiagnosticObservation,
	AllocationDiagnostics,
	BacktestDiagnosticSamples,
	BacktestDiagnosticSamplesResult,
	BacktestDiagnostics,
	BacktestDiagnosticsError,
	BacktestDiagnosticsErrorCode,
	BacktestDiagnosticsResult,
	DiagnosticSignalSide,
	NumericDistribution,
	RiskRejectionReasonCode,
	SignalDiagnosticObservation,
	SignalDiagnostics,
	StrategyRequestedNotionalSamples,
	StrategySignalDiagnostics,
} from "./backtest-diagnostics.types.js";
export { RISK_REJECTION_REASON_CODES } from "./backtest-diagnostics.types.js";
export { backtestRunMachine } from "./backtest-run.machine.js";
export type {
	BacktestError,
	BacktestErrorCode,
	BacktestPermissions,
	BacktestRunContext,
	BacktestRunEvent,
	BacktestRunInput,
} from "./backtest-run.types.js";
export type { PerpTradingCapability } from "./base-perp-admission.js";
export {
	BASE_PERP_ADMISSION,
	resolvePerpTradingCapability,
} from "./base-perp-admission.js";
export {
	baseWalletSessionMachine,
	isBaseWalletAddress,
} from "./base-wallet-session.machine.js";
export type {
	BaseWalletAccount,
	BaseWalletError,
	BaseWalletErrorCode,
	BaseWalletSessionContext,
	BaseWalletSessionEvent,
	BaseWalletSessionInput,
} from "./base-wallet-session.types.js";
export {
	BASE_MAINNET_CHAIN_ID,
	BASE_WALLET_ADDRESS_PATTERN,
} from "./base-wallet-session.types.js";
export type {
	CalibratedStrategyId,
	ConfidenceCalibrationCandidateSummary,
	ConfidenceCalibrationDevelopmentObservation,
	ConfidenceCalibrationErrorCode,
	ConfidenceCalibrationIneligibilityReason,
	ConfidenceCalibrationProfile,
	ConfidenceCalibrationResult,
	ConfidenceCalibrationSelection,
	ConfidenceCalibrationSelectionResult,
} from "./confidence-calibration.js";
export {
	CALIBRATED_STRATEGY_IDS,
	CONFIDENCE_CALIBRATION_PROFILES,
	calibrateConfidence,
	isCalibratedStrategyId,
	isConfidenceCalibrationProfile,
	selectConfidenceCalibrationProfile,
} from "./confidence-calibration.js";
export type {
	ConfidenceCalibrationConfirmationAssessment,
	ConfidenceCalibrationConfirmationFailureReason,
	ConfidenceCalibrationConfirmationObservation,
	ConfidenceCalibrationConfirmationProfile,
	ConfidenceCalibrationConfirmationResult,
	ConfidenceCalibrationConfirmationRunInvariant,
} from "./confidence-calibration-confirmation.js";
export {
	assessConfidenceCalibrationConfirmation,
	CONFIDENCE_CALIBRATION_CONFIRMATION_PROFILES,
} from "./confidence-calibration-confirmation.js";
export type {
	ConfidenceCalibrationTailConfirmationAssessment,
	ConfidenceCalibrationTailConfirmationFailureReason,
	ConfidenceCalibrationTailConfirmationResult,
} from "./confidence-calibration-tail-confirmation.js";
export {
	assessConfidenceCalibrationTailConfirmation,
	CONFIDENCE_CALIBRATION_TAIL_POLICY,
} from "./confidence-calibration-tail-confirmation.js";
export type {
	ConfidenceQuantileDiscreteEstimator,
	ConfidenceQuantileRankPosition,
	ConfidenceQuantileRankResolution,
	ConfidenceQuantileSampleSizeAssessment,
	ConfidenceQuantileSampleSizeCase,
	ConfidenceQuantileSampleSizeObservation,
	ConfidenceQuantileSampleSizePopulation,
	ConfidenceQuantileSampleSizeProtocolEvidence,
	ConfidenceQuantileSampleSizeResult,
	ConfidenceQuantileSampleSizeSummary,
	LessCorrelatedAssetUniverse,
	LessCorrelatedReplicationSource,
	LessCorrelatedReplicationSourceAssessment,
	LessCorrelatedReplicationSourceResult,
} from "./confidence-quantile-sample-size.js";
export {
	assessConfidenceQuantileSampleSizeAudit,
	assessLessCorrelatedReplicationSources,
	CONFIDENCE_QUANTILE_DISCRETE_ESTIMATORS,
	CONFIDENCE_QUANTILE_RANK_RESOLUTIONS,
	CONFIDENCE_QUANTILE_SAMPLE_SIZE_EXPECTED_RUN_KEYS,
	CONFIDENCE_QUANTILE_SAMPLE_SIZE_POPULATIONS,
	classifyConfidenceQuantileRankResolution,
} from "./confidence-quantile-sample-size.js";
export type {
	ConfidenceQuantileEstimator,
	ConfidenceQuantileEstimatorAssessment,
	ConfidenceQuantileSensitivityAssessment,
	ConfidenceQuantileSensitivityFailureReason,
	ConfidenceQuantileSensitivityObservation,
	ConfidenceQuantileSensitivityResult,
	QuantileEstimateResult,
} from "./confidence-quantile-sensitivity.js";
export {
	assessConfidenceQuantileSensitivity,
	CONFIDENCE_QUANTILE_ESTIMATORS,
	CONFIDENCE_QUANTILE_SENSITIVITY_POLICY,
	estimateQuantile,
} from "./confidence-quantile-sensitivity.js";
export type {
	CycleScheduleResolution,
	MissedDecisionInput,
	MissedDecisionResolution,
} from "./cycle-schedule.js";
export {
	planPortfolioProductStaggerMs,
	PORTFOLIO_PRODUCT_STAGGER_MS,
	resolveCycleSchedule,
	resolveMissedDecision,
	SCHEDULE_OFFSET_MINUTES,
} from "./cycle-schedule.js";
export {
	type CycleWakePlan,
	planCycleWake,
	shouldStartPendingCycle,
} from "./cycle-wake.js";
export type {
	DailyRiskAssessment,
	DailyRiskWindow,
	PaperDailyRiskState,
} from "./daily-risk.js";
export { resolveDailyRiskWindow, resolvePaperDailyRisk } from "./daily-risk.js";
export { resolvePaperBreakoutRegime, type BreakoutDiagnostic } from "./paper-breakout-regime.js";
export { BREAKOUT_HOLDOUT, BREAKOUT_CONFIGS, resolvePaperBreakoutHoldout, type BreakoutHoldoutArm } from "./paper-breakout-holdout.js";
export { ABC_HOLDOUT, ABC_PROTOCOL, resolvePaperAbcHoldout, type AbcHoldoutArm } from "./paper-abc-holdout.js";
export { resolveCloudHoldoutTick } from "./paper-holdout-cloud.js";
export * from "./paper-holdout-schedule.js";
export * from "./paper-holdout-schedule.machine.js";
export { resolvePaperAbcEconomic } from "./paper-abc-economic.js";
export * from "./paper-abc-dashboard.js";
export * from "./paper-abc-endurance.js";
export * from "./paper-abc-endurance.machine.js";
export * from "./paper-abc-endurance.metrics.js";
export * from "./paper-abc-monitor.js";
export * from "./paper-abc-monitor.machine.js";
export * from "./paper-abc-watch.js";
export * from "./paper-abc-watch.machine.js";
export * from "./paper-abc-pilot.market.js";
export * from "./paper-abc-pilot.js";
export * from "./paper-abc-pilot.machine.js";
export * from "./paper-abc-activation.proofs.js";
export * from "./paper-abc-activation.js";
export * from "./paper-abc-activation.machine.js";
export * from "./paper-abc-dispatch.js";
export * from "./paper-abc-experiment.calendar.js";
export * from "./paper-abc-experiment.js";
export * from "./paper-abc-experiment.machine.js";
export * from "./paper-abc-experiment.report.js";
export * from "./paper-abc-experiment.resolve.js";
export * from "./paper-abc-continuous.js";
export * from "./paper-abc-continuous.machine.js";
export * from "./paper-abc-parallel.js";
export type * from "./paper-abc-parallel.types.js";
export * from "./paper-abc-parallel.machine.js";
export { paperAbcFixture } from "./paper-abc-parallel.fixture.js";
export { resolvePaperReplayPriorStop, type ReplayPriorStopMode } from "./paper-replay-prior-stop.js";
export { resolvePaperReplayDailyRisk, type ReplayDailyRiskMode, type ReplayDailyRiskPhase } from "./paper-replay-daily-risk.js";
export type {
	DashboardPnlCycleHistory,
	DashboardPnlCycleRow,
	DashboardPnlEquityPoint,
	DashboardPnlHistory,
	DashboardPnlHistoryErrorCode,
	DashboardPnlHistoryResult,
	DashboardPnlOrderRow,
	DashboardPnlProtection,
} from "./dashboard-pnl-history.js";
export {
	DASHBOARD_PNL_HISTORY_DEFAULT_LIMIT,
	DASHBOARD_PNL_HISTORY_MAX_CYCLES,
	projectDashboardPnlHistory,
} from "./dashboard-pnl-history.js";
export type {
	DashboardPortfolioConsolidated,
	DashboardPortfolioErrorCode,
	DashboardPortfolioLastCycle,
	DashboardPortfolioProductInput,
	DashboardPortfolioProductSummary,
	DashboardPortfolioSessionInput,
	DashboardPortfolioSummary,
	DashboardPortfolioSummaryResult,
	DashboardPortfolioSummaryValue,
} from "./dashboard-portfolio-summary.js";
export { projectDashboardPortfolioSummary } from "./dashboard-portfolio-summary.js";
export { dashboardSessionMachine } from "./dashboard-session.machine.js";
export type {
	DashboardCommand,
	DashboardDirectCommand,
	DashboardError,
	DashboardErrorCode,
	DashboardPermissions,
	DashboardRemotePhase,
	DashboardSessionContext,
	DashboardSessionEvent,
	DashboardSessionInput,
} from "./dashboard-session.types.js";
export { DASHBOARD_REMOTE_PHASES } from "./dashboard-session.types.js";
export {
	normalizeMarketAdmission,
	projectDecisionAdmission,
} from "./decision-admission-telemetry.js";
export {
	createExecutionSchedule,
	resolveRiskEvaluationTimestamp,
} from "./execution-resolution.js";
export type {
	ExecutionCandle,
	ExecutionSchedule,
	ExecutionScheduleBucket,
	ExecutionScheduleError,
	ExecutionScheduleErrorCode,
	ExecutionScheduleResult,
} from "./execution-resolution.types.js";
export {
	FUNDING_TREND_ENTER_THRESHOLD,
	FUNDING_TREND_THRESHOLD_PERCENTILE,
} from "./funding-rate-strategy.js";
export {
	admitHyperliquidPerpConfiguration,
	assessPerpOrderIntent,
	floorToSizeIncrement,
	HYPERLIQUID_PERP_POLICY,
} from "./hyperliquid-execution.js";
export { hyperliquidPerpOrderMachine } from "./hyperliquid-execution.machine.js";
export type {
	HyperliquidOrderOutcome,
	HyperliquidPerpAdmission,
	HyperliquidPerpCandidate,
	HyperliquidPerpOrderContext,
	HyperliquidPerpOrderEvent,
	HyperliquidPerpOrderInput,
	HyperliquidPerpProduct,
	HyperliquidRiskEnvelope,
	PerpExecutionError,
	PerpOrderAssessment,
	PerpOrderGateInput,
	PerpOrderIntent,
	PerpRefusalCode,
	PerpRiskGate,
} from "./hyperliquid-execution.types.js";
export type {
	DashboardPerpFill,
	DashboardPerpFillRow,
	DashboardPerpOrderRow,
	DashboardPerpPnlErrorCode,
	DashboardPerpPnlHistory,
	DashboardPerpPnlResult,
	PerpFillFact,
} from "./hyperliquid-fill-persistence.js";
export {
	DASHBOARD_PERP_PNL_DEFAULT_LIMIT,
	DASHBOARD_PERP_PNL_MAX_ORDERS,
	isWellFormedPerpFillFact,
	projectDashboardPerpPnlHistory,
} from "./hyperliquid-fill-persistence.js";
export { liveAccountControlMachine } from "./live-account-control.machine.js";
export type {
	LiveAccountControlAttempts,
	LiveAccountControlContext,
	LiveAccountControlEvent,
	LiveAccountControlInput,
	LiveAccountControlRetryLimits,
} from "./live-account-control.types.js";
export { assessLivePreflight } from "./live-preflight.js";
export type {
	LivePreflightAssessment,
	LivePreflightEvidence,
	LivePreflightFailureReason,
} from "./live-preflight.types.js";
export { liveSellProtectionMachine } from "./live-sell-protection.machine.js";
export type {
	LiveSellProtectionContext,
	LiveSellProtectionEvent,
	LiveSellProtectionInput,
	LiveSellProtectionOutcome,
} from "./live-sell-protection.types.js";
export type {
	LiveTradingAdmission,
	LiveTradingCandidate,
	LiveTradingIdentityAdmission,
	LiveTradingProduct,
	LiveTradingRiskPolicy,
	LiveTradingSizingPolicy,
} from "./live-trading-policy.js";
export {
	assessLiveTradingAgentIdentity,
	assessLiveTradingPolicy,
	LIVE_TRADING_POLICY,
	LIVE_TRADING_POLICY_ID,
	LIVE_TRADING_PRODUCTS,
	liveTradingAgentName,
} from "./live-trading-policy.js";
export type {
	MarketRetryExhaustionReason,
	MarketRetryPlan,
	MarketRetryPlanInput,
	MarketRetryWake,
	MarketRetryWakePayload,
} from "./market-retry-schedule.js";
export {
	alignRetryInstant,
	MARKET_RETRY_DELAYS_MS,
	MARKET_RETRY_MAX_DELAY_MS,
	MARKET_RETRY_MAX_REARMS,
	planMarketRetry,
	resolveMarketRetryDeadline,
	resolveRetryWake,
} from "./market-retry-schedule.js";
export {
	assessBasisGate,
	BASIS_MAX_BPS,
	BASIS_REFERENCE_MAX_AGE_MS,
	type BasisAssessment,
	type BasisCandle,
	type BasisGateInput,
	assessExecutionPriceDivergence,
	candleCloseMarkSource,
	DECISION_MARKET_SOURCE_ORDER,
	EXECUTION_PRICE_MAX_DIVERGENCE_BPS,
	type ExecutionPriceAssessment,
	COINBASE_RATE_LIMIT_BASE_DELAYS_MS,
	COINBASE_RATE_LIMIT_BUDGET_MS,
	COINBASE_RATE_LIMIT_JITTER_RATIO,
	COINBASE_RATE_LIMIT_MAX_ATTEMPTS,
	COINBASE_RATE_LIMIT_MAX_DELAY_MS,
	findOverlappingBasisCandle,
	MARKET_SOURCE_ORDER,
	type MarketSourceFailure,
	type MarketSourceId,
	type MarketSourceResolution,
	planRateLimitBackoff,
	type RateLimitBackoffPlan,
	resolveMarketSource,
} from "./market-source-failover.js";
export {
	isMarketProbeWindowOpen,
	type MarketProbeInput,
	type MarketProbeProvider,
	marketSourceProbeMachine,
} from "./market-source-probe.machine.js";
export type {
	MultiProductPortfolioContext,
	MultiProductPortfolioEvent,
	MultiProductPortfolioInput,
	PortfolioConsolidatedReasonCode,
	PortfolioProductStatus,
	PortfolioRiskDecisionRecord,
	PortfolioRiskLimits,
	PortfolioWorkflowError,
	PortfolioWorkflowErrorCode,
} from "./multi-product-portfolio.machine.js";
export { multiProductPortfolioMachine } from "./multi-product-portfolio.machine.js";
export { openP7PaperDay, resolveP7PaperLimits, type P7PaperDay } from "./p7-paper-limits.js";
export {
	assessP7ExecutionRobustness,
	P7_EXECUTION_SCENARIOS,
	type P7RobustnessAssessment,
	type P7RobustnessMetrics,
	p7ExecutionRobustnessMachine,
} from "./p7-execution-robustness.js";
export {
	assessP7CampaignSnapshot,
	type P7AssessmentSnapshot,
	p7AssessmentMachine,
} from "./p7-prospective-assessment.js";
export {
	applyP7BenchmarkEntry,
	emptyP7BenchmarkEntries,
	type P7BenchmarkEntries,
	type P7BenchmarkLeg,
	p7BenchmarkEntryMachine,
	recoverP7BenchmarkEntry,
} from "./p7-prospective-benchmark-entry.js";
export {
	type P7BenchmarkProfile,
	registerP7BenchmarkProfile,
	sizeP7BenchmarkBuy,
} from "./p7-prospective-benchmarks.js";
export {
	applyP7LocalCampaignCommand,
	evaluateP7LocalCampaignSafety,
	initialP7LocalCampaign,
	type P7LocalCampaignCommand,
	type P7LocalCampaignState,
	p7LocalCampaignMachine,
} from "./p7-prospective-campaign-safety.js";
export {
	applyP7EventMarkCommand,
	checkP7EventMarkClock,
	emptyP7EventMarks,
	expectP7AfterFill,
	hasP7AfterFillBlocker,
	type P7EventMarkSlot,
	type P7EventMarkState,
	p7EventMarkMachine,
} from "./p7-prospective-event-marks.js";
export {
	applyP7JointMarkCommand,
	type P7JointMarkSlot,
} from "./p7-prospective-joint-marks.js";
export {
	applyP7LedgerCommand,
	initializeP7Ledger,
	type P7LedgerCommand,
	type P7LedgerManifest,
	type P7LedgerOutcome,
	type P7LedgerPortfolio,
	type P7LedgerState,
	p7LedgerSlotMachine,
	planP7LedgerRecovery,
} from "./p7-prospective-ledger.js";
export type { P7MarkEvidence } from "./p7-prospective-marks.js";
export {
	applyP7MarkCommand,
	emptyP7MarkState,
	evaluateP7MarkCommitClock,
	type P7MarkCommand,
	type P7MarkSlot,
	type P7MarkState,
	p7HourlyMarkMachine,
	planP7MarkRecovery,
	reportP7MarkCoverage,
} from "./p7-prospective-marks.js";
export {
	consolidateP7Marks,
	consumeP7Depth,
	type P7DepthPrice,
	type P7LiquidationMark,
	type P7MarkScope,
	planP7Pricing,
	valueP7Liquidation,
} from "./p7-prospective-pricing.js";
export {
	evaluateP7PricingCommitClock,
	isP7PricingCommitRequest,
	type P7PricingCommitRequest,
} from "./p7-prospective-pricing-commit.js";
export {
	evaluateP7ExecutionBook,
	type P7BookEligibility,
	type P7QuoteScope,
} from "./p7-prospective-quote.js";
export type {
	P7ShadowAuthority,
	P7ShadowPhase,
} from "./p7-shadow-lifecycle.js";
export { transitionP7Shadow } from "./p7-shadow-lifecycle.js";
export type {
	P7Product,
	P7ShadowCommand,
	P7ShadowJob,
	P7ShadowProjection,
} from "./p7-shadow-runner.js";
export {
	applyP7Shadow,
	hasP7InterruptedAdmission,
	initializeP7Shadow,
	isP7ShadowRiskPolicy,
	P7_DAY,
	P7_HOUR,
	P7_PRODUCTS,
	p7ShadowCommitSignature,
	p7ShadowSafety,
	planP7ShadowDailyRecovery,
	planP7ShadowDecision,
	planP7ShadowJobs,
	planP7ShadowPricing,
	suspendP7ShadowForRequestGap,
} from "./p7-shadow-runner.js";
export type {
	P7SourceBook,
	P7SourceProduct,
	P7SourceQualification,
} from "./p7-source-profile.js";
export { evaluateP7SourceCandidate } from "./p7-source-profile.js";
export type {
	CandleCloseMarkSource,
	PaperValuation,
	PaperValuationErrorCode,
	PaperValuationInput,
	PaperValuationMark,
	PaperValuationQuality,
	PaperValuationResult,
} from "./paper-valuation.js";
export {
	acceptPaperValuationMark,
	CANDLE_CLOSE_MARK_SOURCES,
	isCandleCloseMarkSource,
	isValidPaperValuationMark,
	normalizePaperValuationMark,
	projectPaperValuation,
} from "./paper-valuation.js";
export type {
	DurablePaperBook,
	DurablePaperPosition,
	PaperBookCommand,
	PaperBookCommandResult,
	PaperBookResetAudit,
} from "./paper-book-durability.js";
export {
	applyPaperBookCommand,
	classifyDurableBookPayload,
	paperBookAfterRestart,
	parseDurablePaperBook,
	shouldRecoverDurablePortfolio,
} from "./paper-book-durability.js";
export type { DurableBookLoad } from "./paper-book-durability.js";
export { perpOrderUiMachine } from "./perp-order-ui.machine.js";
export type {
	PerpOrderFormDraft,
	PerpOrderUiContext,
	PerpOrderUiErrorCode,
	PerpOrderUiEvent,
	PerpOrderUiInput,
	PerpOrderUiPermissions,
	PerpOrderUiResult,
} from "./perp-order-ui.types.js";
export {
	assessCanaryEvidence,
	assessEngineeringEvidence,
	assessOperationsEvidence,
	assessProductionLaunchScope,
	assessResearchEvidence,
	assessRiskEvidence,
} from "./production-launch.js";
export { productionLaunchMachine } from "./production-launch.machine.js";
export type {
	CanaryEvidence,
	CanaryFailureReason,
	EngineeringEvidence,
	EngineeringFailureReason,
	OperationsEvidence,
	OperationsFailureReason,
	ProductionLaunchAssessment,
	ProductionLaunchContext,
	ProductionLaunchEvent,
	ProductionLaunchFailureReason,
	ProductionLaunchScope,
	ProductionLaunchStage,
	ResearchEvidence,
	ResearchFailureReason,
	ResearchProductEvidence,
	RiskEvidence,
	RiskFailureReason,
} from "./production-launch.types.js";
export {
	activeProtectivePolicyEquals,
	createProtectiveOrderPlan,
	isValidProtectiveExitPolicy,
	isValidRegimeConditionalExitPolicy,
	isValidRegimeExitArm,
	resolveProtectiveOpen,
	resolveProtectiveRange,
	resolveRegimeExitArm,
	summarizeProtectiveExits,
} from "./protective-order.js";
export { protectiveOrderMachine } from "./protective-order.machine.js";
export type {
	ActiveProtectiveExitPolicy,
	CreateProtectiveOrderPlanInput,
	ProtectiveCancelReason,
	ProtectiveExitCounts,
	ProtectiveExitKind,
	ProtectiveExitPolicy,
	ProtectiveExitReason,
	ProtectiveExitResolution,
	ProtectiveExitSummaryInput,
	ProtectiveNoTrigger,
	ProtectiveOpen,
	ProtectiveOrderContext,
	ProtectiveOrderError,
	ProtectiveOrderErrorCode,
	ProtectiveOrderEvent,
	ProtectiveOrderInput,
	ProtectiveOrderPlan,
	ProtectiveRange,
	ProtectiveResolution,
	ProtectiveResult,
	RegimeConditionalExitPolicy,
	RegimeExitArm,
} from "./protective-order.types.js";
export { qualityGateMachine } from "./quality-gate.machine.js";
export type {
	QualityGateContext,
	QualityGateError,
	QualityGateErrorCode,
	QualityGateEvent,
	QualityGateSource,
	QualityGateStage,
} from "./quality-gate.types.js";
export {
	classifyRegimeObservation,
	DEFAULT_REGIME_PERMISSIONS,
	isValidRegimeFilterPolicy,
	isValidRegimeObservation,
	isValidRegimePermissions,
	resolveRegimePermission,
} from "./regime-filter.js";
export { regimeFilterMachine } from "./regime-filter.machine.js";
export type {
	EmaSlopeRegimePolicy,
	EmaThresholdRegimePolicy,
	RegimeFilterContext,
	RegimeFilterError,
	RegimeFilterErrorCode,
	RegimeFilterEvent,
	RegimeFilterInput,
	RegimeFilterPolicy,
	RegimeFilterStopReason,
	RegimeKind,
	RegimeObservation,
	RegimePermissions,
	RegimePermissionsResult,
} from "./regime-filter.types.js";
export type { RegimeConditionalSizingPolicy } from "./regime-sizing.js";
export {
	isValidRegimeConditionalSizingPolicy,
	resolveRegimeSizingProfile,
} from "./regime-sizing.js";
export type {
	ReleaseEvidence,
	ReleaseEvidenceError,
	ReleaseEvidenceGate,
	ReleaseEvidenceInput,
	ReleaseEvidenceResult,
} from "./release-evidence.js";
export {
	createReleaseEvidence,
	RELEASE_EVIDENCE_GATES,
	validateReleaseEvidence,
} from "./release-evidence.js";
export { resolveTargetSignalQuantity } from "./signal-sizing.js";
export type {
	SignalSizingError,
	SignalSizingErrorCode,
	SignalSizingResult,
} from "./signal-sizing.types.js";
export type {
	SpotPermission,
	SpotPermissionError,
	SpotPermissionResult,
} from "./spot-permission.js";
export {
	resolveSpotPermission,
	SPOT_QUANTITY_TOLERANCE,
} from "./spot-permission.js";
export type {
	TargetExposureCandle,
	TargetExposureDecision,
	TargetExposureInput,
	TargetExposureReason,
} from "./target-exposure.js";
export {
	annualizedRealizedVolatility,
	decisionCandlePnl,
	planTargetExposure,
	resolveEffectiveDriftThreshold,
	resolveEffectiveMinOrderNotional,
	roundTripCostFraction,
	simpleMovingAverage,
	TARGET_EXPOSURE_COST_DEFAULTS,
	TARGET_EXPOSURE_MIN_ABSOLUTE_CAP,
	TARGET_EXPOSURE_MIN_CANDLES,
	TARGET_EXPOSURE_POLICY,
	targetExposureRiskGate,
} from "./target-exposure.js";
export { tradingCycleMachine } from "./trading-cycle.machine.js";
export type {
	AuditEvidence,
	DeploymentReport,
	ExecutionCheck,
	ExecutionEvidence,
} from "./paper-execution-audit.js";
export {
	comparePaperExecution,
	summarizePaperDeployments,
} from "./paper-execution-audit.js";
export type {
	PaperAuditExport,
	PaperCycleEvidence,
	PaperEvidenceAuthor,
	PaperEvidenceEvent,
	PaperEvidenceRow,
} from "./paper-cycle-evidence.js";
export {
	projectPaperAuditExport,
	reducePaperCycleEvidence,
} from "./paper-cycle-evidence.js";
export type * from "./paper-replay-parity.types.js";
export { comparePaperReplayParity } from "./paper-replay-parity.js";
export { resolvePaperMarketExecution, type PaperMarketMode } from "./paper-market-execution.js";
export { resolvePassiveProtectionAnchor, type PassiveProtectionMode } from "./paper-passive-protection.js";
export { resolvePassiveOrder } from "./paper-passive-order.js";
export type {
	PassiveObservation,
	PassiveOrder,
	PassiveResolution,
} from "./paper-passive-order.js";
export { paperPassiveOrderMachine } from "./paper-passive-order.machine.js";
export type * from "./paper-passive-runtime.types.js";
export { resolvePassiveAdmission, resolvePassiveReservation, verifyPassiveSettlement } from "./paper-passive-runtime.js";
export { paperPassiveRuntimeMachine } from "./paper-passive-runtime.machine.js";
export { resolvePaperTimeExit } from "./paper-time-exit.js";
export { resolvePaperShortEntry, type PaperShortEntryMode } from "./paper-short-entry.js";
export * from "./paper-asset-entry.js";
export * from "./paper-immediate-take-profit.js";
export * from "./paper-confluence.js";
export * from "./paper-atr-distance.js";
export * from "./paper-atr-break-even.js";
export * from "./paper-reentry.js";
export * from "./paper-risk-allocation.js";
export * from "./paper-stop-overshoot.js";
export * from "./paper-stop-observer.js";
export * from "./paper-stop-observer.machine.js";
export * from "./paper-stop-market.js";
export * from "./paper-stop-market-replay.js";
export * from "./paper-stop-market-replay.machine.js";
export * from "./paper-stop-market-replay.types.js";
export * from "./paper-stop-market-window.js";
export * from "./paper-stop-market-window.machine.js";
export * from "./paper-stop-market-window.types.js";
export * from "./paper-stop-market-relay.js";
export * from "./paper-stop-market-relay.machine.js";
export * from "./paper-stop-market-relay.types.js";
export * from "./paper-stop-market-clock.js";
export * from "./paper-stop-market-clock.machine.js";
export * from "./paper-stop-market-clock.types.js";
export * from "./paper-stop-market-clock-cloud.js";
export * from "./paper-stop-market-clock-cloud.machine.js";
export * from "./paper-stop-market-clock-cloud.types.js";
export * from "./paper-stop-market-clock-remote.js";
export * from "./paper-stop-market-clock-remote.machine.js";
export * from "./paper-stop-market-clock-remote.types.js";
export * from "./paper-stop-autonomous.js";
export * from "./paper-stop-autonomous.machine.js";
export * from "./paper-stop-autonomous-egress.js";
export * from "./paper-stop-autonomous-release.js";
export * from "./paper-stop-autonomous-release.machine.js";
export * from "./paper-stop-autonomous-qualification.js";
export * from "./paper-stop-autonomous-qualification.machine.js";
export * from "./paper-stop-autonomous-network.js";
export * from "./paper-stop-autonomous-network.machine.js";
export * from "./paper-stop-autonomous-network-budget.js";
export * from "./paper-stop-autonomous-shared.js";
export * from "./paper-stop-autonomous-shared.machine.js";
export * from "./paper-stop-autonomous-signed.js";
export * from "./paper-stop-autonomous-signed.machine.js";
export * from "./paper-stop-autonomous-early.js";
export * from "./paper-stop-autonomous-early.machine.js";
export * from "./paper-stop-autonomous-handoff.js";
export * from "./paper-stop-autonomous-handoff.machine.js";
export * from "./paper-stop-autonomous-verifier.js";
export * from "./paper-stop-autonomous-link.js";
export * from "./paper-stop-autonomous-link.machine.js";
export * from "./paper-stop-autonomous-replay.js";
export * from "./paper-stop-autonomous-replay.machine.js";
export * from "./paper-stop-autonomous-replay.types.js";
export * from "./paper-stop-bridge.js";
export * from "./paper-stop-bridge.machine.js";
export * from "./paper-stop-comparison.js";
export * from "./paper-stop-shadow.js";
export * from "./paper-stop-continuity.types.js";
export {
	initialPaperStopContinuity,
	nextPaperStopContinuitySlot,
	resolveDayStopContinuity,
	resolveHandoffStopContinuity,
	resolvePaperStopContinuity,
} from "./paper-stop-continuity.js";
export * from "./paper-stop-cloud.types.js";
export * from "./paper-stop-cloud.js";
export * from "./paper-stop-cloud.machine.js";
export * from "./paper-stop-delivery.types.js";
export * from "./paper-stop-delivery.js";
export * from "./paper-stop-delivery.machine.js";
export * from "./paper-stop-feed.types.js";
export * from "./paper-stop-feed.js";
export * from "./paper-stop-feed.machine.js";
export * from "./paper-stop-feed-metrics.js";
export * from "./paper-stop-pilot.js";
export * from "./paper-stop-day.types.js";
export * from "./paper-stop-day.js";
export * from "./paper-stop-day.machine.js";
export * from "./paper-stop-day-metrics.js";
export * from "./paper-stop-handoff.js";
export * from "./paper-stop-autonomy.types.js";
export * from "./paper-stop-autonomy.js";
export * from "./paper-stop-autonomy.machine.js";
export * from "./paper-stop-autonomy-plan.js";
export * from "./paper-stop-autonomy-watch.js";
export * from "./paper-stop-publication.js";
export * from "./paper-stop-collector.js";
export * from "./paper-stop-collector.machine.js";
export * from "./paper-stop-collector.types.js";
export * from "./paper-stop-container.js";
export * from "./paper-stop-container.machine.js";
export * from "./paper-stop-container.types.js";
export * from "./paper-stop-restore.js";
export * from "./paper-stop-restore-wake.js";
export * from "./paper-stop-restore.machine.js";
export * from "./paper-stop-restore.types.js";
export * from "./paper-stop-interlock.js";
export * from "./paper-stop-interlock-cloud.js";
export * from "./paper-stop-interlock.machine.js";
export * from "./paper-stop-interlock.types.js";
export * from "./paper-stop-portfolio.js";
export * from "./paper-stop-portfolio.machine.js";
export * from "./paper-stop-portfolio.types.js";
export * from "./paper-stop-settlement.js";
export * from "./paper-stop-settlement.machine.js";
export * from "./paper-stop-settlement.types.js";
export * from "./paper-stop-depth-settlement.js";
export * from "./paper-stop-depth-settlement.machine.js";
export * from "./paper-stop-depth-settlement.types.js";
export * from "./paper-stop-rollover.js";
export * from "./paper-stop-rollover.machine.js";
export * from "./paper-stop-rollover.types.js";
export * from "./paper-stop-reconcile.js";
export * from "./paper-stop-reconcile.machine.js";
export * from "./paper-stop-reconcile.types.js";
export * from "./paper-stop-reconcile-cloud.js";
export * from "./paper-stop-reconcile-cloud.machine.js";
export * from "./paper-stop-reconcile-cloud.types.js";
export { validateMarketGrid } from "./paper-abc-market-grid.js";
export * from "./paper-stop-continuity.machine.js";
export * from "./paper-stop-concurrency.js";
export * from "./paper-stop-campaign.types.js";
export * from "./paper-stop-campaign.js";
export * from "./paper-stop-campaign.machine.js";
export { resolvePaperBreakEven, type PaperBreakEvenDiagnostic } from "./paper-break-even.js";
export {
	DEFAULT_PAPER_POSITION_PROTECTION_OPTIONS,
	normalizePaperPositionProtection,
	resolvePaperPositionProtection,
} from "./paper-position-protection.js";
export type {
	PaperPositionProtection,
	PaperPositionProtectionInput,
	PaperPositionProtectionOptions,
} from "./paper-position-protection.js";
export {
	computePaperRiskBasedAllocationBounds,
	DEFAULT_PAPER_SIGNAL_POLICY,
	evaluatePaperOpenPositionExit,
	evaluatePaperPassiveLimitFill,
	filterPaperEntrySignals,
	resolveEffectivePaperProtectionOptions,
	resolveEffectivePaperProtectionRisk,
	resolvePaperPassiveBook,
	selectPaperLeaderIndicators,
} from "./paper-signal-policy.js";
export type {
	PaperEntryFilterInput,
	PaperExitReasonCode,
	PaperLeaderIndicators,
	PaperOpenPositionExitDecision,
	PaperOpenPositionExitInput,
	PaperOrderBookTop,
	PaperPassiveBookInput,
	PaperPassiveLimitFillDecision,
	PaperPassiveLimitFillInput,
	PaperPolicyCandle,
	PaperPolicyIndicators,
	PaperPolicySignal,
	PaperRiskBounds,
	PaperRiskBoundsInput,
	PaperScaledSignal,
	PaperSignalPolicyConfig,
} from "./paper-signal-policy.js";
export type {
	ControlPermissions,
	CycleOutcome,
	MarketAdmission,
	RetryAttempts,
	RetryLimits,
	ShutdownMode,
	TradingCycleContext,
	TradingCycleEvent,
	TradingCycleInput,
	WorkflowError,
	WorkflowErrorCode,
	WorkflowPhase,
} from "./trading-cycle.types.js";
