import { allocateSignals, type AllocationInput } from "@dodash/allocator";
import type { OrderIntent } from "@dodash/domain";
import {
	resolvePaperAbcEconomic,
	resolvePaperShortEntry,
} from "@dodash/models";

export type PaperAbcOmission = Pick<
	OrderIntent,
	"productId" | "strategyIds" | "quantity"
>;

/** Simulator only. Apply the veto to the final sized intent, never to individual signals. */
export function allocatePaperAbc(
	input: AllocationInput,
	arm: unknown,
	configHash: unknown,
) {
	const options = resolvePaperAbcEconomic(arm, configHash);
	if (
		options === "INVALID" ||
		input.combineMode !== "MAX" ||
		input.allowShort !== true
	)
		return "INVALID";
	const allocation = allocateSignals(input);
	if (!allocation.ok || !allocation.value.orders.length)
		return { allocation, omitted: false } as const;
	const [order] = allocation.value.orders;
	if (!order || allocation.value.orders.length !== 1) return "INVALID";
	const position = input.positionQuantities?.[order.productId];
	if (position === undefined || !Number.isFinite(position)) return "INVALID";
	if (resolvePaperShortEntry(options.shortEntry, position, order) === "KEEP")
		return { allocation, omitted: false } as const;
	const { productId, strategyIds, quantity } = order;
	return {
		allocation: allocateSignals({ ...input, signals: [] }),
		omitted: true,
		omission: { productId, strategyIds, quantity },
	} as const;
}
