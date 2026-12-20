// Offline only: Node ≥22.15 with built workspace dependencies and local SWI-Prolog.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { ABC_PROTOCOL } from "@dodash/models";
import { stats } from "../../../apps/agent/scripts/breakout-stats.mjs";

// Native TS stripping preserves .js import specifiers. Resolve only local TS sources.
const root = new URL("../", import.meta.url).href;
const loader = registerHooks({
	resolve(specifier, context, next) {
		if (
			context.parentURL?.startsWith(root) &&
			specifier.startsWith(".") &&
			specifier.endsWith(".js")
		)
			return next(`${specifier.slice(0, -3)}.ts`, context);
		return next(specifier, context);
	},
});
const { replayAbcEconomic, runReplay } = await import("./parity-replay.ts");
const proof = process.argv.includes("--incremental")
	? await import("./abc-book-proof.mjs")
	: null;
loader.deregister();

function match(actual, expected, field) {
	if (!isDeepStrictEqual(actual, expected)) throw Error(`MISMATCH:${field}`);
}
function evidence(study, digest) {
	const bytes = readFileSync(
		new URL(
			`../../../docs/analysis/evidence-paper-${study}-2026-12-19.json`,
			import.meta.url,
		),
	);
	match(createHash("sha256").update(bytes).digest("hex"), digest, study);
	return JSON.parse(bytes);
}
function fingerprint(rows) {
	const hash = createHash("sha256");
	for (const row of rows) hash.update(JSON.stringify(row)).update("\n");
	return hash.digest("hex");
}
const short = evidence(
	"short-entry",
	"fbdcfdab3f2c19cd10178c568d85983c22132b715f2cd8c5b60ea96d6e3bced5",
);
const atr = evidence(
	"atr-trailing",
	"98d78947ff5f0709f230c0822e592859a348926e42b8b176ecba56f328b30f37",
);
match(short.reference, atr.reference, "REFERENCE");
match(Object.keys(ABC_PROTOCOL.arms).sort(), ["A", "B", "C"], "ARMS");
const report = [];
for (let pass = 1; pass <= 2; pass++) {
	for (const [arm, config] of Object.entries(ABC_PROTOCOL.arms)) {
		const { input, rows, omitted } = await replayAbcEconomic(
			arm,
			config.configHash,
		);
		match(input.datasetHash, short.reference.datasetHash, "DATASET");
		match(rows.length, 19196, "COUNT");
		const trace = fingerprint(rows);
		if (arm === "A" && pass === 1) {
			const baseline = await runReplay(
				input,
				"PAPER_WAKE",
				"SETTLEMENT_CLOSE",
				"PREVIOUS_MARK",
				"STOP_FIRST",
			);
			match(fingerprint(baseline), trace, "DEFAULT");
		}
		const portfolio = stats(input, rows, input.products);
		const byProduct = Object.fromEntries(
			input.products.map((id) => [
				id,
				stats(
					input,
					rows.filter((r) => r.productId === id),
					[id],
				),
			]),
		);
		const omissions = {
			count: omitted.length,
			hash: fingerprint(omitted),
			byProduct: Object.fromEntries(
				input.products.map((id) => [
					id,
					omitted.filter((o) => o.productId === id).length,
				]),
			),
		};
		for (const oracle of arm === "B"
			? [short, atr]
			: [arm === "A" ? short : atr]) {
			const expected = oracle.arms[config.mode];
			match(expected.configHash, config.configHash, "CONFIG");
			match(expected.parity, "MATCH", "PARITY");
			match(expected.compared, rows.length, "COMPARED");
			match(trace, expected.traceHashes.replay, "ROWS");
			match(trace, expected.repeated.replay, "REPEATED");
			match(omissions, expected.omitted, "OMISSIONS");
			match(portfolio, expected.portfolio, "PORTFOLIO");
			match(byProduct, expected.byProduct, "PRODUCTS");
		}
		const incremental = proof
			? await proof.proveBook({ input, arm, pass, rows, omitted })
			: undefined;
		if (proof && pass === 2)
			match(
				incremental.stateHash,
				report.find((entry) => entry.arm === arm).incremental.stateHash,
				"STATE",
			);
		report.push({
			incremental,
			pass,
			arm,
			count: rows.length,
			trace,
			omissions,
			pnl: portfolio.pnl,
			// Already reconciled against the frozen evidence and, for --incremental,
			// the full trace of restored decisions. Never sum capital across arms.
			portfolio,
			byProduct,
		});
	}
}
console.log(
	JSON.stringify(
		{ scope: "DESCRIPTIVE_ONLY", status: "MATCH", report },
		null,
		2,
	),
);
