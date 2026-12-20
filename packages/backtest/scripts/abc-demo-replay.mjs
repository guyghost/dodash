// Node >=22.15, built workspace dependencies and SWI-Prolog. No market source.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { enduranceCandles } from "../../../apps/agent/test/abc-endurance/fixture.ts";
import { swi } from "../../../apps/agent/test/abc-lab/indicators-swi.ts";
import { rollingIndicators } from "./parity-indicators.ts";

// Native TS stripping leaves .js imports intact; limit resolution to TS sources.
const roots = ["../", "../../../models/"].map(
	(path) => new URL(path, import.meta.url).href,
);
const loader = registerHooks({
	resolve(specifier, context, next) {
		if (
			context.parentURL?.endsWith(".ts") &&
			roots.some((root) => context.parentURL.startsWith(root)) &&
			specifier.startsWith(".") &&
			specifier.endsWith(".js")
		)
			return next(`${specifier.slice(0, -3)}.ts`, context);
		return next(specifier, context);
	},
});
const { abcConfig, stepPaperAbcBook } = await import("./abc-book.ts");
const {
	ABC_DASHBOARD: manifest,
	dashboardStage,
	resolvePaperAbcDashboard,
} = await import("../../../models/paper-abc-dashboard.ts");
const { continuousBatch } = await import(
	"../../../models/paper-abc-continuous.ts"
);
loader.deregister();

const { products, warmup, intervalMs } = abcConfig;
const { count } = manifest;
assert.deepEqual(manifest.products, products);
assert.equal(manifest.intervalMs, intervalMs);
export async function replayDemo(onBatch) {
	const inputs = Array.from({ length: count }, (_, index) =>
		enduranceCandles(index),
	);
	const candles = {},
		snapshots = {};

	for (const product of products) {
		const rows = inputs.flatMap((input) => input[product]);
		const indicators = rollingIndicators(rows, abcConfig.indicators);
		assert.deepEqual(indicators.slice(warmup - 1, warmup + 3), swi[product]);
		candles[product] = rows;
		snapshots[product] = indicators.map((item, i) =>
			i < warmup - 1 ? null : item,
		);
	}

	const books = { A: null, B: null, C: null };
	const batches = [];
	for (let index = 0; index < count; index++) {
		const end = warmup + index + 1;
		const batch = (grid) =>
			Object.fromEntries(
				products.map((product) => [
					product,
					grid[product].slice(index ? end - 1 : 0, end),
				]),
			);
		const closedBatch = batch(candles);
		const indicators = batch(snapshots);
		// Match C2: the overlap belongs to the market proof, not to the economic step.
		const market = continuousBatch(
			products.map((productId) => ({
				productId,
				candles: candles[productId].slice(index ? end - 2 : 0, end),
			})),
		);
		const marketHash = createHash("sha256")
			.update(market.fingerprint)
			.digest("hex");
		const closeAt = market.close;
		assert.equal(closeAt, manifest.firstClose + index * intervalMs);
		const prices = Object.fromEntries(
			products.map((id) => [id, closedBatch[id].at(-1).close]),
		);
		const stages = [];
		const results = {};
		for (const arm of Object.keys(books)) {
			const result = await stepPaperAbcBook({
				arm,
				previous: books[arm],
				closedBatch,
				indicators,
			});
			assert.notEqual(result, "INVALID");
			assert.equal(result.next.revision, index + 1);
			assert.equal(result.next.closeAt, closeAt);
			results[arm] = result;
			assert.equal(result.decisions.length, products.length);
			books[arm] = result.next;
			stages.push(dashboardStage(arm, marketHash, result));
		}
		if (index < 3) {
			const rows = stages.flatMap((stage) => stage.decisions);
			assert.equal(
				rows.filter((row) => row.admission === "APPROVED").length,
				[5, 0, 5][index],
			);
			assert.equal(
				rows
					.flatMap((row) => row.settlements)
					.filter((s) => s.outcome === "FILLED").length,
				[0, 5, 5][index],
			);
			assert.deepEqual(
				stages.map((stage) => stage.omitted.length),
				index === 0 ? [0, 2, 2] : [0, 0, 0],
			);
		}
		onBatch?.({ closedBatch, indicators, results });
		batches.push({ closeAt, marketHash, prices, stages });
	}
	const json = `${JSON.stringify({ manifest, batches }, (_key, value) => {
		if (typeof value === "number") assert(Number.isFinite(value));
		return value;
	})}\n`;
	// Validate exactly the JSON the browser will consume, at every selectable close.
	const demo = JSON.parse(json);
	for (let cursor = 1; cursor <= count; cursor++) {
		const result = resolvePaperAbcDashboard({ ...demo, cursor });
		assert.equal(result.status, "READY", `Invalid projection at ${cursor}`);
		assert.equal(result.view.curve.length, cursor);
	}
	return json;
}
