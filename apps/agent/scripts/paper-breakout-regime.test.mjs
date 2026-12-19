// P1.2 — only the descriptive December 15 archive, never a user-supplied window.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { loadParityInput } from "../../../packages/backtest/scripts/parity-input.ts";
import {
	compareTraces,
	fingerprint,
	replayMirror,
	summarizeArm,
} from "./breakout-arms.mjs";
import { breakoutVersions } from "./breakout-versions.mjs";
import { runAgent } from "./parity-agent.ts";

vi.mock("agents", () => ({ Agent: class {} }));
const output = process.env.PAPER_REGIME_REPORT;

async function execute(engine, input, mode) {
	const skipped = [];
	const record = (productId, closeAt, side) =>
		skipped.push({ productId, closeAt, side });
	const rows = await engine(
		mode === "OFF" ? input : { ...input, breakoutDiagnostic: { mode, record } },
	);
	return { rows, skipped };
}
function changes(reference, rows) {
	const decision = ({ order, admission, rejection }) => ({
		order,
		admission,
		rejection,
	});
	for (const [i, row] of rows.entries()) {
		const before = reference[i];
		if (row.closeAt !== before.closeAt || row.productId !== before.productId)
			throw Error("GRID");
		if (JSON.stringify(decision(row)) !== JSON.stringify(decision(before))) {
			expect(row.signals).toEqual(before.signals);
			return {
				closeAt: row.closeAt,
				productId: row.productId,
				before: decision(before),
				after: decision(row),
			};
		}
	}
	return null;
}
test.skipIf(!output)(
	"P1.2 V3 — repeated directional and OFF portfolio vs frozen A0",
	async () => {
		const control = JSON.parse(
			readFileSync(
				new URL(
					"../../../docs/analysis/evidence-paper-breakout-comparison-2026-12-19.json",
					import.meta.url,
				),
				"utf8",
			),
		);
		const input = await loadParityInput("PORTFOLIO");
		const versions = breakoutVersions("regime");
		expect(input.datasetHash).toBe(control.reference.datasetHash);
		expect(input.configHash).toBe(control.reference.configHash);
		expect(input.products).toEqual(control.reference.products);
		const arms = {};
		let reference;
		let firstChangedDecision;
		for (const mode of ["OFF", "DIRECTIONAL"]) {
			const configHash =
				mode === "OFF"
					? input.configHash
					: createHash("sha256")
							.update(JSON.stringify({ base: input.configHash, mode }))
							.digest("hex");
			const arm = { ...input, configHash };
			const agent = await execute(runAgent, arm, mode);
			const replay = await execute(replayMirror, arm, mode);
			const { result, traceHashes } = compareTraces(
				{ ...control.reference, configHash },
				versions,
				agent.rows,
				replay.rows,
			);
			expect(result.status, JSON.stringify(result.first)).toBe("MATCH");
			expect(result.compared).toBe(19196);
			expect(agent.skipped).toEqual(replay.skipped);
			const summary = summarizeArm(arm, replay.rows, result, traceHashes);
			if (mode === "OFF") {
				expect(summary).toEqual(control.arms.A0_5M_LIVE);
				reference = replay.rows;
			} else firstChangedDecision = changes(reference, replay.rows);
			const repeated = {};
			for (const [name, engine] of Object.entries({
				agent: runAgent,
				replay: replayMirror,
			})) {
				const again = await execute(engine, arm, mode);
				expect(again.skipped).toEqual(agent.skipped);
				repeated[name] = fingerprint(again.rows);
			}
			expect(repeated).toEqual(traceHashes);
			const counts = Object.fromEntries(
				input.products.map((id) => [id, { BUY: 0, SELL: 0 }]),
			);
			for (const { productId, side } of agent.skipped)
				counts[productId][side]++;
			arms[mode] = {
				...summary,
				repeated,
				skipped: {
					total: agent.skipped.length,
					counts,
					first: agent.skipped[0] ?? null,
					hash: fingerprint(agent.skipped),
				},
			};
		}
		expect(breakoutVersions("regime")).toEqual(versions);
		writeFileSync(
			output,
			`${JSON.stringify({ scope: "DESCRIPTIVE_ONLY", reference: control.reference, versions, firstChangedDecision, arms }, null, 2)}\n`,
			{ flag: "wx" },
		);
	},
	300000,
);
