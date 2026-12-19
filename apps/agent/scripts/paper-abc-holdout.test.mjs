// P1.6. The real CLI has neither a date override nor a simulation input.
import { createHash } from "node:crypto";
import {
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import {
	resolvePaperAbcHoldout as decide,
	ABC_PROTOCOL as protocol,
	ABC_HOLDOUT as window,
} from "@dodash/models";
import { expect, test, vi } from "vitest";
import {
	captureAbcHoldout,
	loadAbcHoldoutFixture,
	loadAbcHoldoutInput,
} from "../../../packages/backtest/scripts/abc-holdout-input.ts";
import { holdoutVersions } from "./holdout-versions.mjs";
import { abcDifference, abcLedger } from "./paper-abc-report.mjs";
import { runSandbox } from "./paper-abc-sandbox.mjs";

// Engine imports must follow sandbox installation.
const { runAgent } = await import("./parity-agent.ts");
const { compareTraces, fingerprint, replayMirror, summarizeArm } = await import(
	"./breakout-arms.mjs"
);

function gridFor(input) {
	const series = input.candles[input.products[0]];
	expect(input.configHash).toBe(protocol.arms.A.configHash);
	expect(input.products).toEqual(window.products);
	expect(input.broker).toEqual(protocol.broker);
	expect(input.portfolioRisk).toEqual(protocol.portfolioRisk);
	expect(input.warmup).toBe(window.warmup);
	expect(input.initialCapital).toBe(protocol.initialUsdPerProduct);
	expect(input.policy).toMatchObject({
		allowShort: true,
		riskBudgetSizing: true,
		passiveExecution: "NEXT_PRIMARY_CLOSE",
	});
	return {
		scope: input.scope,
		products: input.products,
		firstClose: series[input.warmup].start + input.intervalMs,
		count: series.length - input.warmup,
		intervalMs: input.intervalMs,
		initialCapital: input.initialCapital,
		datasetHash: input.datasetHash,
		convention: input.policy.passiveExecution,
		portfolioRisk: input.portfolioRisk,
		market: { agent: "PAPER_WAKE", replay: "PAPER_WAKE", wakeOffsetMs: 1 },
		passiveAnchor: { agent: "SETTLEMENT_CLOSE", replay: "SETTLEMENT_CLOSE" },
		dailyRisk: { agent: "PREVIOUS_MARK", replay: "PREVIOUS_MARK" },
		priorStop: { agent: "STOP_FIRST", replay: "STOP_FIRST" },
	};
}
async function replayArm(input, grid, versions, id) {
	const { configHash, shortEntry, atrAdaptiveTrailing, mode } =
		protocol.arms[id];
	const expectedMode = atrAdaptiveTrailing
		? `${shortEntry}_ATR_TRAILING`
		: shortEntry;
	expect(mode).toBe(expectedMode);
	const expectedHash =
		mode === "OFF"
			? input.configHash
			: createHash("sha256")
					.update(JSON.stringify({ base: input.configHash, mode }))
					.digest("hex");
	expect(configHash).toBe(expectedHash);
	const arm = { ...input, configHash };
	const execute = (engine) =>
		runSandbox(engine, arm, shortEntry, atrAdaptiveTrailing);
	const agent = await execute(runAgent),
		replay = await execute(replayMirror);
	const { result, traceHashes } = compareTraces(
		{ ...grid, configHash },
		versions,
		agent.rows,
		replay.rows,
	);
	expect(result.status, JSON.stringify(result.first)).toBe("MATCH");
	expect(result.compared).toBe(18432);
	expect(agent.run.omitted).toEqual(replay.run.omitted);
	const repeated = {};
	for (const [name, engine] of Object.entries({
		agent: runAgent,
		replay: replayMirror,
	})) {
		const again = await execute(engine);
		repeated[name] = fingerprint(again.rows);
		expect(again.run.omitted).toEqual(replay.run.omitted);
	}
	const summary = {
		...summarizeArm(arm, replay.rows, result, traceHashes, true),
		shortEntry,
		atrAdaptiveTrailing,
		repeated,
		datasetHash: input.datasetHash,
		omitted: {
			count: replay.run.omitted.length,
			hash: fingerprint(replay.run.omitted),
		},
	};
	const ledger = abcLedger(replay.rows, replay.run.entries, summary);
	for (const t of Object.values(summary.byProduct))
		expect(t.capital).toBe(input.initialCapital);
	return { summary, ledger };
}
async function evaluate(directory, simulation = false) {
	const asOf = Date.now();
	if (!Number.isSafeInteger(asOf) || asOf < window.endAt)
		return decide({ asOf });
	let stage = "ARCHIVE";
	try {
		const versions = holdoutVersions("abc");
		const input = await (simulation
			? loadAbcHoldoutFixture
			: loadAbcHoldoutInput)(directory);
		const grid = gridFor(input),
			arms = {},
			ledgers = {};
		stage = "REPLAY";
		for (const id of ["A", "B", "C"]) {
			const { summary, ledger } = await replayArm(input, grid, versions, id);
			arms[id] = summary;
			ledgers[id] = ledger;
		}
		const manifest = {
			protocol: protocol.protocol,
			versions,
			after: holdoutVersions("abc"),
		};
		const verdict = decide({ asOf, manifest, grid, arms });
		if (verdict.status === "INVALID") return { ...verdict, stage };
		const differences = {};
		for (const [a, b] of [
			["A", "B"],
			["B", "C"],
			["A", "C"],
		])
			differences[`${b}-${a}`] = abcDifference(
				arms[a].portfolio,
				arms[b].portfolio,
				ledgers[a],
				ledgers[b],
			);
		if (simulation)
			return {
				status: "SIMULATION_ONLY",
				coverage: Object.values(arms).map((a) => a.compared),
			};
		return { ...verdict, manifest, grid, arms, differences };
	} catch (error) {
		if (stage === "REPLAY") console.error("ABC replay failed", error);
		return { ...decide({ asOf }), stage };
	}
}
function publish(directory, output, result) {
	if (
		![
			"NOT_CONFIRMED",
			"FILTER_ONLY",
			"FILTER_AND_ATR",
			"INCONCLUSIVE",
		].includes(result.status)
	)
		throw Error("NO_VERDICT");
	const parent = realpathSync(dirname(output));
	if (
		parent.split(sep).some((x) => x.startsWith("evidence-paper-")) ||
		parent === realpathSync(directory)
	)
		throw Error("OUTPUT");
	writeFileSync(
		join(parent, basename(output)),
		`${JSON.stringify(
			result,
			(_key, value) => {
				if (typeof value === "number" && !Number.isFinite(value))
					throw Error("METRIC");
				return value;
			},
			2,
		)}\n`,
		{ flag: "wx" },
	);
}
const directory = process.env.PAPER_ABC_ARCHIVE,
	output = process.env.PAPER_ABC_REPORT,
	smoke = process.env.PAPER_ABC_SMOKE === "1";
test.skipIf(!directory && !output)(
	"P1.6 — offline prospective comparison",
	async () => {
		if (!directory || !output || smoke) throw Error("INPUT");
		const result = await evaluate(directory);
		console.log("P1.6", result.status);
		if (result.status === "WAITING") return;
		if (result.status === "INVALID")
			throw Error(`INVALID_${result.stage ?? "INPUT"}`);
		publish(directory, output, result);
	},
	600000,
);
test("V1 — no archive access before closure and no overwrite or fixture publication", async () => {
	const root = mkdtempSync(join(tmpdir(), "abc-guard-"));
	const clock = vi.spyOn(Date, "now").mockReturnValue(window.endAt - 1);
	try {
		expect((await evaluate(null)).status).toBe("WAITING");
		clock.mockReturnValue(window.endAt);
		expect((await evaluate(null)).status).toBe("INVALID");
		const file = join(root, "existing");
		writeFileSync(file, "untouched");
		expect(() => publish(tmpdir(), file, { status: "FILTER_ONLY" })).toThrow(
			"EEXIST",
		);
		expect(() => publish(root, file, { status: "FILTER_ONLY" })).toThrow(
			"OUTPUT",
		);
		expect(() => publish(root, file, { status: "SIMULATION_ONLY" })).toThrow(
			"NO_VERDICT",
		);
		expect(readFileSync(file, "utf8")).toBe("untouched");
	} finally {
		clock.mockRestore();
		rmSync(root, { recursive: true, force: true });
	}
});
test.skipIf(!smoke)(
	"V2/V3 — isolated full synthetic grid, three arms and twelve passes",
	async () => {
		if (directory || output) throw Error("INPUT");
		const { products } = JSON.parse(
			readFileSync(
				new URL(
					"../../../docs/analysis/evidence-paper-optimization-2026-12-15/candles-5m.json",
					import.meta.url,
				),
				"utf8",
			),
		);
		const root = mkdtempSync(join(tmpdir(), "abc-fixture-")),
			path = join(root, "archive");
		const clock = vi.spyOn(Date, "now").mockReturnValue(window.endAt);
		try {
			await captureAbcHoldout(path, async (_url, init) => {
				const { coin } = JSON.parse(init.body).req;
				return Response.json(
					products[`${coin}-USD`]
						.slice(0, window.count + window.warmup)
						.map((bar, i) => {
							const t = window.archiveStart + i * window.intervalMs;
							return {
								s: coin,
								i: "5m",
								t,
								T: t + window.intervalMs - 1,
								o: String(bar.open),
								c: String(bar.close),
								l: String(bar.low),
								h: String(bar.high),
								v: String(bar.volume),
							};
						}),
				);
			});
			expect((await evaluate(path)).status).toBe("INVALID");
			expect(await evaluate(path, true)).toEqual({
				status: "SIMULATION_ONLY",
				coverage: [18432, 18432, 18432],
			});
		} finally {
			clock.mockRestore();
			rmSync(root, { recursive: true, force: true });
		}
	},
	600000,
);
