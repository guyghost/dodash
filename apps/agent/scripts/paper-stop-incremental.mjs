import { isDeepStrictEqual } from "node:util";
import { runShadowBook } from "./paper-stop-shadow-book.mjs";
import { shadowBookFixture } from "./paper-stop-shadow-fixture.mjs";

function positive(ms) {
	if (!Number.isFinite(ms) || ms <= 0) throw Error("INVALID_TIMING");
	return ms;
}

function summarize(samples) {
	if (!Array.isArray(samples?.steps) || samples.steps.length !== 12)
		throw Error("INVALID_TIMING");
	const validationMs = positive(samples.validationMs);
	const loadingMs = positive(samples.loadingMs);
	const steps = Array.from(samples.steps, (sample, index) => {
		const indicatorsMs = positive(sample?.indicatorsMs);
		const portfolioMs = positive(sample?.portfolioMs);
		return {
			revision: index + 1,
			indicatorsMs,
			portfolioMs,
			totalMs: positive(indicatorsMs + portfolioMs),
		};
	});
	// Bootstrap computes two indicator windows per product; only the eleven
	// subsequent, single-window steps are comparable increments.
	const increments = steps
		.slice(1)
		.map((step) => step.totalMs)
		.sort((a, b) => a - b);
	return {
		validationMs,
		loadingMs,
		steps,
		bootstrapMs: steps[0].totalMs,
		medianIncrementMs: increments[5],
		maxIncrementMs: increments.at(-1),
		totalMs: positive(
			steps.reduce((sum, step) => sum + step.totalMs, validationMs + loadingMs),
		),
	};
}

/** Local engine phases only. Fixture construction and parity replay are excluded. */
export async function benchmarkShadowBook() {
	let samples;
	// Measure the first pass so that the reference replay does not pre-load the engine.
	const rows = await runShadowBook(shadowBookFixture(), (result) => {
		samples = result;
	});
	const timing = summarize(samples);
	const reference = await runShadowBook(shadowBookFixture());
	if (rows.length !== 4 || !isDeepStrictEqual(rows, reference))
		throw Error("PARITY_MISMATCH");
	return { rows, timing: { ...timing, exactParity: true } };
}
