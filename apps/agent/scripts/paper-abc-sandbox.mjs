// Vitest only. Import before either engine; never install a runtime switch.

import { resolvePaperShortEntry } from "@dodash/models";
import { vi } from "vitest";

vi.mock("agents", () => ({ Agent: class {} }));
const sandbox = vi.hoisted(() => ({ current: null }));
// Every passive intent in A0 settles on the next primary close before policy.
// Verify that invariant independently on the resulting rows of both engines.
vi.mock("@dodash/models", async (importOriginal) => {
	const models = await importOriginal();
	const { allocateSignals } = await vi.importActual("@dodash/allocator");
	return {
		...models,
		// Switch only the already-modelled trailing option, not atrAdaptiveMode
		// (which would also alter entry confidence and ordinary signal exits).
		resolveEffectivePaperProtectionOptions(policy, options) {
			const opts = models.resolveEffectivePaperProtectionOptions(
				policy,
				sandbox.current?.atr
					? { ...options, atrAdaptiveTrailing: true }
					: options,
			);
			const run = sandbox.current;
			if (run) {
				if (
					policy?.atrAdaptiveMode ||
					Boolean(opts?.atrAdaptiveTrailing) !== run.atr
				)
					throw Error("PROTECTION_OPTIONS");
				run.protectionCalls++;
			}
			return opts;
		},
		evaluatePaperOpenPositionExit(input) {
			const ordinary = models.evaluatePaperOpenPositionExit(input);
			const run = sandbox.current;
			if (!run?.timed || ordinary.kind === "EXIT") return ordinary;
			const {
				productId,
				positionQuantity,
				averagePrice,
				enteredAt,
				timeframeMs: intervalMs,
				lastCandle,
			} = input;
			const closeAt = lastCandle.start + intervalMs;
			const side = positionQuantity > 0 ? "SELL" : "BUY";
			// Identify an ordinary reduction using the real MAX netting. Closing size is
			// independent of free collateral, spread and execution style in this profile.
			let existingExit = false;
			if (ordinary.signals.some((s) => s.side === side)) {
				const preview = allocateSignals({
					agentId: "preview",
					cycleId: "preview",
					decisionId: "preview",
					signals: ordinary.signals,
					marketPrices: { [productId]: lastCandle.close },
					positionQuantities: { [productId]: positionQuantity },
					allowShort: true,
					combineMode: "MAX",
					closeFullPositionOnSell: true,
					minNetQuantity: run.arm.minNetQuantity,
					capitalAvailable: 0,
					maxDecisionNotional: run.arm.maxDecisionNotional,
				});
				if (!preview.ok) throw Error(preview.error.code);
				existingExit = preview.value.orders.length > 0;
			}
			const decision = models.resolvePaperTimeExit({
				mode: "LOSS_AT_15M",
				intervalMs,
				closeAt,
				enteredAt,
				positionQuantity,
				averagePrice,
				close: lastCandle.close,
				...run.arm.broker,
				pending: false,
				existingExit,
			});
			if (decision === "INVALID_TIME_EXIT") throw Error(decision);
			if (decision === "KEEP") return ordinary;
			run.proposals.push({
				productId,
				enteredAt,
				closeAt,
				side,
				quantity: Math.abs(positionQuantity),
			});
			return {
				kind: "EXIT",
				reasonCode: decision,
				quantity: Math.abs(positionQuantity),
				side,
				forceMarketExecution: true,
				wickTakeProfitPrice: null,
			};
		},
	};
});
vi.mock("@dodash/allocator", async (importOriginal) => {
	const original = await importOriginal();
	return {
		...original,
		allocateSignals(input) {
			const result = original.allocateSignals(input);
			const run = sandbox.current;
			if (!run || !result.ok) return result;
			run.allocationCalls++;
			if (!result.value.orders.length) return result;
			const [order] = result.value.orders;
			const { productId, clientOrderId, strategyIds, side, quantity } = order;
			const position = input.positionQuantities?.[productId];
			if (
				!Number.isFinite(position) ||
				result.value.orders.length !== 1 ||
				input.combineMode !== "MAX" ||
				!input.allowShort
			)
				throw Error("NOT_A0");
			if (resolvePaperShortEntry(run.mode, position, order) === "OMIT_SHORT") {
				run.omitted.push({ productId, strategyIds, quantity });
				// Return the real allocator's NO_ACTION shape; never re-net opposing signals.
				return original.allocateSignals({ ...input, signals: [] });
			}
			if (position === 0)
				run.entries.set(`${productId}:${clientOrderId}`, { side, strategyIds });
			return result;
		},
	};
});

export async function runSandbox(engine, arm, mode, atr, timed = false) {
	if (sandbox.current) throw Error("CONCURRENT_SANDBOX");
	const run = {
		mode,
		arm,
		atr,
		timed,
		allocationCalls: 0,
		protectionCalls: 0,
		proposals: [],
		omitted: [],
		entries: new Map(),
	};
	sandbox.current = run;
	try {
		const rows = await engine(arm);
		if (!run.allocationCalls || !run.protectionCalls)
			throw Error("MISSING_SANDBOX");
		return { rows, run };
	} finally {
		sandbox.current = null;
	}
}
