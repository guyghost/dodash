import {
	computePaperRiskBasedAllocationBounds,
	DEFAULT_PAPER_SIGNAL_POLICY as defaults,
	type PaperRiskBounds,
	type PaperRiskBoundsInput,
} from "./paper-signal-policy.js";

type Costs = Readonly<{
	makerFeeBps: number;
	feeBps: number;
	slippageBps: number;
}>;
const positive = (value: number) => Number.isFinite(value) && value > 0;
const validBps = (value: number) =>
	Number.isFinite(value) && value >= 0 && value < 10_000;
function defaultPolicy(policy: PaperRiskBoundsInput["policy"]) {
	return (
		policy === undefined ||
		(policy !== null &&
			typeof policy === "object" &&
			!Array.isArray(policy) &&
			Object.entries(policy).every(
				([key, value]) =>
					Object.hasOwn(defaults, key) && Reflect.get(defaults, key) === value,
			))
	);
}

/** Diagnostic historique de taille uniquement. Le plafond est commun aux deux sens avant MAX. */
export function resolvePaperRiskAllocation(
	mode: string,
	input: PaperRiskBoundsInput,
	broker: Costs,
): PaperRiskBounds | "INVALID" {
	if (
		(mode !== "C" && mode !== "NET_STOP" && mode !== "NET_BUFFER") ||
		!input ||
		!Number.isFinite(input.positionQuantity)
	)
		return "INVALID";
	if (mode === "C" || input.positionQuantity !== 0)
		return computePaperRiskBasedAllocationBounds(input);
	const { cash, lastClose: price, atr, risk, maxDecisionNotional } = input;
	if (
		input.allowPaperShort !== true ||
		(input.riskBudgetSizing !== undefined && input.riskBudgetSizing !== true) ||
		!defaultPolicy(input.policy) ||
		!positive(cash) ||
		!positive(price) ||
		atr === undefined ||
		!positive(atr) ||
		!positive(maxDecisionNotional) ||
		risk?.stopLossBps !== 50 ||
		risk.atrStopLossMultiple !== 1.8 ||
		!broker ||
		![broker.makerFeeBps, broker.feeBps, broker.slippageBps].every(validBps)
	)
		return "INVALID";
	const ordinary = computePaperRiskBasedAllocationBounds(input);
	const maker = broker.makerFeeBps / 10_000,
		fee = broker.feeBps / 10_000,
		slippage = broker.slippageBps / 10_000;
	const buffer = mode === "NET_BUFFER" ? atr : 0;
	let worstLoss = 0;
	for (const direction of [1, -1]) {
		const basis = price * (1 + direction * maker);
		const stop =
			basis - direction * (Math.max(0.005 * basis, 1.8 * atr) + buffer);
		const fill = stop * (1 - direction * slippage);
		const loss = direction * (basis - fill) + fee * fill;
		if (![basis, stop, fill, loss].every(positive)) return "INVALID";
		worstLoss = Math.max(worstLoss, loss);
	}
	const budget = Math.max(
		defaults.minRiskBudgetUsd,
		defaults.riskBudgetEquityRatio * cash,
	);
	const cap = (price * budget) / worstLoss;
	if (!positive(cap) || !positive(ordinary.effectiveMaxDecisionNotional))
		return "INVALID";
	return Object.freeze({
		...ordinary,
		effectiveMaxDecisionNotional: Math.min(
			ordinary.effectiveMaxDecisionNotional,
			cap,
		),
	});
}
