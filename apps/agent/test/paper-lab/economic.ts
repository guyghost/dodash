import { createProductId, createSignal } from "@dodash/domain";
import {
	ABC_PROTOCOL,
	resolvePaperAbcEconomic,
	resolvePaperPositionProtection,
} from "@dodash/models";
import { allocatePaperAbc } from "../../../../packages/backtest/src/paper-abc-economic.js";

/** Same allocator and protection resolver as the offline mirror, never an order submission. */
export function verifyEconomic() {
	const id = createProductId("BTC-USD");
	if (!id.ok) throw Error("PRODUCT");
	const productId = id.value;
	function sell(strategyId: string) {
		const signal = createSignal({
			productId,
			strategyId,
			side: "SELL",
			confidence: 1,
			suggestedSize: 1,
			reasonCode: "TEST",
		});
		if (!signal.ok) throw Error("SIGNAL");
		return signal.value;
	}
	return Object.entries(ABC_PROTOCOL.arms).map(([arm, { configHash }]) => {
		const settings = resolvePaperAbcEconomic(arm, configHash);
		if (settings === "INVALID") throw Error("CONFIG");
		function proposal(quantity: number, strategies: string[]) {
			const result = allocatePaperAbc(
				{
					agentId: "abc",
					cycleId: "cycle-1",
					decisionId: "decision-1",
					signals: strategies.map(sell),
					marketPrices: { [productId]: 100 },
					capitalAvailable: 10000,
					maxDecisionNotional: 5000,
					minNetQuantity: 0.0001,
					positionQuantities: { [productId]: quantity },
					allowShort: true,
					combineMode: "MAX",
				},
				arm,
				configHash,
			);
			if (result === "INVALID" || !result.allocation.ok)
				throw Error("ALLOCATION");
			const { orders, outcome } = result.allocation.value;
			if (
				result.omitted
					? orders.length !== 0 || outcome !== "NO_ACTION"
					: orders.length !== 1 || orders[0]?.side !== "SELL"
			)
				throw Error("INTENT");
			return result.omitted;
		}
		const veto = proposal(0, ["breakout"]);
		if (
			veto !== (arm !== "A") ||
			proposal(1, ["breakout"]) ||
			proposal(0, ["breakout", "ema-cross"])
		)
			throw Error("VETO");
		const protection = resolvePaperPositionProtection(null, {
			positionQuantity: 1,
			averagePrice: 100,
			enteredAt: 300000,
			candles: [{ start: 600000, high: 100.8, low: 99.9, close: 100.5 }],
			timeframeMs: 300000,
			atr: 1,
			risk: {
				stopLossBps: 50,
				takeProfitBps: 150,
				atrStopLossMultiple: 1.8,
				atrTakeProfitMultiple: 3.5,
			},
			options: { atrAdaptiveTrailing: settings.atrAdaptiveTrailing },
		});
		if (
			!protection ||
			!(arm === "C"
				? Math.abs(protection.stopLossPrice - 98.2) < 1e-8
				: protection.stopLossPrice > 100)
		)
			throw Error("STOP");
		return { arm, veto, adaptive: settings.atrAdaptiveTrailing };
	});
}
