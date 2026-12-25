import {
	STOP_SETTLEMENT_HASH,
	type StopDepthSettlementEvent,
} from "@dodash/models";
import { describe, expect, it } from "vitest";
import { sameDepthValue, settleDepthEvents } from "../src/depth-settlement.js";

// This suite never manufactures an authorization. The native depth bench
// exercises full broker replay against the regenerated P2.1p snapshot.
const fakeBook = {
	arm: "C",
	revision: 15,
	closeAt: 1798028100000,
	pockets: {},
};
const prefix = [
	{
		type: "PUBLISH",
		trialId: "control",
		hash: STOP_SETTLEMENT_HASH[15],
		book: fakeBook,
		publishedAt: fakeBook.closeAt + 1,
	},
	{ type: "SEAL" },
] as unknown as StopDepthSettlementEvent[];
describe("P2.1t depth evidence admission", () => {
	it.each([
		"",
		STOP_SETTLEMENT_HASH[15],
		JSON.stringify(fakeBook),
		JSON.stringify({
			book: fakeBook,
			revision: 15,
			hash: STOP_SETTLEMENT_HASH[15],
		}),
		JSON.stringify({ status: "ready", book: fakeBook, approved: true }),
	])("does not trust a supplied digest, book, or decision %#", async (raw) => {
		await expect(settleDepthEvents(raw, prefix)).rejects.toThrow(
			"INVALID_SOURCE",
		);
	});
	it("refuses oversized or non-string sources without coercing them", async () => {
		await expect(
			settleDepthEvents(" ".repeat(1048577), prefix),
		).rejects.toThrow("INVALID_SOURCE");
		await expect(
			settleDepthEvents(
				{
					toString() {
						throw Error("UNTRUSTED");
					},
				} as unknown as string,
				prefix,
			),
		).rejects.toThrow("INVALID_SOURCE");
	});
	it("refuses empty, truncated or over-budget observation journals", async () => {
		for (const events of [[], prefix.slice(0, 1), Array(123).fill(prefix[0])])
			await expect(settleDepthEvents("{}", events)).rejects.toThrow(
				"INVALID_SEQUENCE",
			);
	});
	it("refuses a journal containing executable values before the first await", async () => {
		const events = structuredClone(prefix);
		Object.assign(events[0]!, { toJSON: () => fakeBook });
		await expect(settleDepthEvents("{}", events)).rejects.toThrow(
			"INVALID_JOURNAL",
		);
	});
});

it("compares nested proof values exactly without lossy JSON coercion", () => {
	const proof = { fills: [{ fee: 0.01, executedAt: 15 }], approved: false };
	expect(
		sameDepthValue(
			{ approved: false, fills: [{ executedAt: 15, fee: 0.01 }] },
			proof,
		),
	).toBe(true);
	expect(
		sameDepthValue(
			{ ...proof, fills: [{ fee: 0.01 + Number.EPSILON, executedAt: 15 }] },
			proof,
		),
	).toBe(false);
	expect(sameDepthValue({ ...proof, flag: undefined }, proof)).toBe(false);
	expect(sameDepthValue([NaN], [null])).toBe(false);
	expect(sameDepthValue(new Map(), {})).toBe(false);
	expect(sameDepthValue({ 0: 1, length: 1 }, [1])).toBe(false);
	expect(sameDepthValue(-0, 0)).toBe(false);
});
