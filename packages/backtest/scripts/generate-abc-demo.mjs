// Offline: node packages/backtest/scripts/generate-abc-demo.mjs
// Node >=22.15, built workspace dependencies and SWI-Prolog. No market source.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { syntheticCandles } from "../../../apps/agent/test/abc-lab/indicators-fixture.ts";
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
const prefix = [0, 1, 2].map(syntheticCandles);

// Continue the C2 prices in binary ticks. Independent phase lengths, drift,
// pullbacks and varying volume are inputs only, never portfolio outcomes.
const paths = {
	"BTC-USD": { tick: 8, turns: [37, 53, 88, 108], drift: [4, -5, 7, -6, 5] },
	"ETH-USD": { tick: 0.25, turns: [24, 65, 114], drift: [6, -4, 5, -6] },
	"SOL-USD": { tick: 1 / 64, turns: [44, 82, 130], drift: [5, -6, 4, -5] },
	"XRP-USD": { tick: 1 / 4096, turns: [31, 74, 104], drift: [-4, 6, -5, 5] },
};
function series(product, rank) {
	const rows = prefix.flatMap((batch) => batch[product]);
	const { tick, turns, drift } = paths[product];
	let center = rows.at(-1).close / tick;
	for (let i = 3; i < count; i++) {
		const previous = rows.at(-1);
		const phase = turns.filter((turn) => i >= turn).length;
		const step = drift[phase];
		const cycle = (i + rank * 9) % (17 + rank);
		center += step + (cycle === 0 ? -9 * step : 0);
		const noise = (i * 13 + rank * 3) % 7;
		const close =
			(center + ((i + rank) % 2 === 0 ? 1 : -1) * (10 + noise)) * tick;
		const open = previous.close;
		const spread = (3 + (noise % 3)) * tick;
		rows.push({
			start: previous.start + intervalMs,
			open,
			high: Math.max(open, close) + spread,
			low: Math.min(open, close) - spread,
			close,
			volume: 100 + ((i * 17 + rank * 23) % 53),
		});
	}
	return rows;
}

const candles = {},
	snapshots = {};
for (const [rank, product] of products.entries()) {
	const rows = series(product, rank);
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
writeFileSync(
	new URL("../../../apps/dashboard/src/abc/demo.json", import.meta.url),
	json,
);
console.log(
	`${count} batches, ${Buffer.byteLength(json)} bytes, SHA256 ${createHash("sha256").update(json).digest("hex")}`,
);
