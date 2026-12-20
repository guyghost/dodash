import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { products, syntheticCandles } from "../abc-lab/indicators-fixture.js";
import { enduranceCandles, enduranceWindow } from "./fixture.js";
import oracle from "./oracle.json" with { type: "json" };
import { hashCanonical } from "./proof.js";

it("P1.7f V1: preserves C2 and all 580 causal windows without reading later candles", () => {
	const initial = syntheticCandles(0);
	let previous = enduranceWindow(-1);
	for (const id of products)
		expect(previous[id]).toEqual(initial[id]!.slice(0, 200));
	expect(oracle.proofs).toHaveLength(144);
	for (let i = 0; i < 144; i++) {
		const input = enduranceCandles(i);
		if (i < 3) expect(input).toEqual(syntheticCandles(i));
		expect(hashCanonical(input)).toBe(oracle.proofs[i]!.input);
		const window = enduranceWindow(i);
		for (const id of products) {
			expect(input[id]).toHaveLength(i === 0 ? 201 : 1);
			const last = input[id]!.at(-1)!;
			expect(last.start).toBe(Date.UTC(2027, 1, 2, 0, 5 * i));
			expect(window[id]).toStrictEqual([...previous[id]!.slice(1), last]);
		}
		previous = window;
	}
	for (const index of [-2, 0.5, 144, Infinity, NaN]) {
		expect(() => enduranceCandles(index)).toThrow("INVALID_BATCH");
		expect(() => enduranceWindow(index)).toThrow("INVALID_BATCH");
	}
	expect(() => enduranceCandles(-1)).toThrow("INVALID_BATCH");
});

it("P1.7f V1: canonical proof ignores object insertion order but preserves arrays and exact numbers", () => {
	const reference = hashCanonical({
		A: [
			{ id: 1, price: 1 },
			{ id: 2, price: 2 },
		],
		B: null,
	});
	expect(
		hashCanonical({
			B: null,
			A: [
				{ price: 1, id: 1 },
				{ price: 2, id: 2 },
			],
		}),
	).toBe(reference);
	expect(
		hashCanonical({
			A: [
				{ id: 2, price: 2 },
				{ id: 1, price: 1 },
			],
			B: null,
		}),
	).not.toBe(reference);
	expect(
		hashCanonical({
			A: [
				{ id: 1, price: 1 + Number.EPSILON },
				{ id: 2, price: 2 },
			],
			B: null,
		}),
	).not.toBe(reference);
	for (const bad of [NaN, Infinity, -Infinity, undefined, new Date(0)])
		expect(() => hashCanonical({ A: [{ price: bad }] })).toThrow(
			"INVALID_PROOF",
		);
});

const digest = (path: string) =>
	createHash("sha256")
		.update(readFileSync(new URL(path, import.meta.url)))
		.digest("hex");
it("P1.7f V1: frozen hashes bind every proof and the original public bytes", () => {
	expect(oracle.version).toBe("P1.7f-v1");
	expect(digest("./oracle.json")).toBe(
		"9a88667ce135b88879ed32a93a4496e4e4231bd3a12def174447a5fcf19a8c94",
	);
	expect(digest("../../../dashboard/src/abc/demo.json")).toBe(oracle.demoHash);
});

const swi = spawnSync("swipl", ["--version"]);
it.skipIf((swi.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")(
	"P1.7f V1: two fresh SWI passes match all six frozen hashes per lot and all 144 public prefixes",
	() => {
		const script = fileURLToPath(
			new URL(
				"../../../../packages/backtest/scripts/generate-abc-endurance.mjs",
				import.meta.url,
			),
		);
		execFileSync(process.execPath, [script]);
	},
	60_000,
);
