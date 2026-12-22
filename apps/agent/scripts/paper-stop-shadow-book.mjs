import { registerHooks } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { validateMarketDataIntegrity } from "@dodash/domain";
import { ABC_PROTOCOL, continuousBatch } from "@dodash/models";

const { products, intervalMs, warmup } = ABC_PROTOCOL;

export { loadEngine as loadShadowEngine };

async function loadEngine() {
	const roots = ["../../../packages/backtest/", "../test/abc-endurance/"].map(
		(path) => new URL(path, import.meta.url).href,
	);
	const hook = registerHooks({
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
	try {
		const [{ stepPaperAbcBook }, { enduranceIndicators }] = await Promise.all([
			import("../../../packages/backtest/scripts/abc-book.ts"),
			import("../test/abc-endurance/indicators.ts"),
		]);
		return { stepPaperAbcBook, enduranceIndicators };
	} finally {
		hook.deregister();
	}
}

// Reject a revised overlap before doing any Tau work. After bootstrap the
// indicator engine expects a connector plus one new close, not another warmup.
function replayInputs(windows) {
	if (!Array.isArray(windows) || windows.length !== 12)
		throw Error("INVALID_STEP");
	const steps = [];
	for (const [cursor, batch] of windows.entries()) {
		const { close, series } = batch;
		if (
			!Number.isSafeInteger(close) ||
			close % intervalMs !== 0 ||
			close !== windows[0].close + cursor * intervalMs ||
			!Array.isArray(series) ||
			series.length !== products.length
		)
			throw Error("INVALID_STEP");
		for (const [i, { productId, candles }] of series.entries()) {
			if (
				productId !== products[i] ||
				!Array.isArray(candles) ||
				candles.length !== warmup + 1 ||
				candles.at(-1).start !== close - intervalMs ||
				!validateMarketDataIntegrity(candles, intervalMs, null).ok ||
				(cursor > 0 &&
					!isDeepStrictEqual(
						candles.slice(0, -1),
						windows[cursor - 1].series[i].candles.slice(1),
					))
			)
				throw Error("INVALID_STEP");
		}
		if (batch.fingerprint !== continuousBatch(series).fingerprint)
			throw Error("INVALID_STEP");
		steps.push(
			cursor === 0
				? batch
				: continuousBatch(
						series.map(({ productId, candles }) => ({
							productId,
							candles: candles.slice(-2),
						})),
					),
		);
	}
	return structuredClone(steps);
}

/** @param {readonly import('@dodash/models').ContinuousBatch[]} windows
 * @param {(timing:{validationMs:number, loadingMs:number,steps:{indicatorsMs:number,portfolioMs:number}[]})=>void} [onTiming]
 * @returns {Promise<import('@dodash/models').ParityRow[]>} */
export async function runShadowBook(windows, onTiming) {
	try {
		// No clock reads or callbacks on the public, uninstrumented path.
		const samples = onTiming ? [] : null;
		const started = onTiming && performance.now();
		const steps = replayInputs(windows);
		const validated = onTiming && performance.now();
		const { stepPaperAbcBook, enduranceIndicators } = await loadEngine();
		const loaded = onTiming && performance.now();
		let previous = null;
		for (const [cursor, batch] of steps.entries()) {
			// A is the shared-history slot, not a second portfolio. Expose only C's candles.
			const before = onTiming && performance.now();
			const inputs = await enduranceIndicators(batch, {
				control: { cursor },
				books: { A: { candles: previous?.candles } },
			});
			const indicated = onTiming && performance.now();
			const result = await stepPaperAbcBook({ arm: "C", previous, ...inputs });
			if (
				result === "INVALID" ||
				result.next.arm !== "C" ||
				result.next.configHash !== ABC_PROTOCOL.arms.C.configHash ||
				result.next.revision !== cursor + 1 ||
				result.next.closeAt !== batch.close ||
				result.decisions.length !== products.length ||
				!products.every(
					(id, i) =>
						result.decisions[i]?.productId === id &&
						result.decisions[i].closeAt === batch.close,
				)
			)
				throw Error("INVALID_STEP");
			if (onTiming) {
				samples.push({
					indicatorsMs: indicated - before,
					portfolioMs: performance.now() - indicated,
				});
			}
			if (cursor === steps.length - 1) {
				onTiming?.({
					validationMs: validated - started,
					loadingMs: loaded - validated,
					steps: samples,
				});
				return result.decisions;
			}
			previous = result.next;
		}
	} catch {
		throw Error("INVALID_STEP");
	}
}
