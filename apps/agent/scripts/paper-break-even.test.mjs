import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createOrderIntent } from "@dodash/domain";
import { resolvePaperBreakEven } from "@dodash/models";
import { executePaperOrder } from "@dodash/paper-execution";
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
function unwrap(r) {
	if (!r.ok) throw Error(r.error.code);
	return r.value;
}
test.each([1, -1])(
	"V1 — broker recovers entry cash at theoretical MARKET equilibrium (%i)",
	(sign) => {
		for (const scale of [0, 1]) {
			const broker = {
				feeBps: 6 * scale,
				slippageBps: 2 * scale,
				makerFeeBps: scale,
				allowShort: true,
			};
			const intent = (opening) =>
				unwrap(
					createOrderIntent({
						productId: "BTC-USD",
						clientOrderId: opening ? "entry" : "exit",
						decisionId: "test",
						strategyIds: ["breakout"],
						side: opening === sign > 0 ? "BUY" : "SELL",
						quantity: 2,
						type: opening ? "LIMIT" : "MARKET",
						limitPrice: opening ? 100 : null,
					}),
				);
			const book = unwrap(
				executePaperOrder(
					{ positionQuantity: 0, cash: 10000, averagePrice: 0 },
					intent(true),
					100,
					300000,
					broker,
				),
			).portfolio;
			const next = resolvePaperBreakEven({
				...book,
				...broker,
				mode: "NET_AT_CLOSE",
				intervalMs: 300000,
				lastTradeAt: 300000,
				closeAt: 600000,
				close: 100 + sign,
				pending: false,
				protection: {
					averagePrice: book.averagePrice,
					enteredAt: 300000,
					side: sign > 0 ? "LONG" : "SHORT",
					extremePrice: 100 + sign,
					stopLossPrice: 100 - sign,
					takeProfitPrice: 100 + sign * 2,
				},
			});
			expect(next.kind).toBe("TIGHTEN");
			const exit = unwrap(
				executePaperOrder(
					book,
					intent(false),
					next.protection.stopLossPrice,
					900001,
					broker,
				),
			);
			expect(exit.portfolio.cash).toBeCloseTo(10000, 9);
			expect(exit.portfolio.positionQuantity).toBe(0);
		}
	},
);
const sum = (trades) => trades.reduce((s, t) => s + t.pnl, 0);
function closedTrades(rows) {
	const open = new Map(),
		trades = [];
	for (const row of rows) {
		const { productId, positionQuantity, closeAt, realizedPnl } = row;
		const existing = open.get(productId);
		const fill = row.settlements.find((s) => s.outcome === "FILLED");
		if (!existing && positionQuantity) {
			const side = positionQuantity > 0 ? "LONG" : "SHORT";
			const key = JSON.stringify([
				productId,
				closeAt,
				positionQuantity,
				row.averagePrice,
			]);
			open.set(productId, {
				key,
				productId,
				side,
				entry: closeAt,
				quantity: positionQuantity,
				entryPrice: fill.price,
				base: realizedPnl,
			});
		} else if (existing && !positionQuantity) {
			trades.push({
				...existing,
				exit: closeAt,
				exitPrice: fill.price,
				pnl: realizedPnl - existing.base,
			});
			open.delete(productId);
		}
	}
	expect(open.size).toBe(0);
	return trades;
}
function directions(trades) {
	return Object.fromEntries(
		["LONG", "SHORT"].map((side) => {
			const group = trades.filter((t) => t.side === side),
				wins = group.filter((t) => t.pnl > 0),
				losses = group.filter((t) => t.pnl < 0);
			return [
				side,
				{
					closed: group.length,
					wins: wins.length,
					losses: losses.length,
					gains: sum(wins),
					negative: sum(losses),
					net: sum(group),
				},
			];
		}),
	);
}
function attribution(before, after) {
	const a = new Map(before.map((t) => [t.key, t])),
		b = new Map(after.map((t) => [t.key, t]));
	const removed = before.filter((t) => !b.has(t.key)),
		added = after.filter((t) => !a.has(t.key));
	const changed = before
		.filter((t) => b.has(t.key))
		.flatMap((t) => {
			const other = b.get(t.key);
			return other.exit === t.exit && Math.abs(t.pnl - other.pnl) < 1e-8
				? []
				: [
						{
							key: t.key,
							exitBefore: t.exit,
							exitAfter: other.exit,
							priceBefore: t.exitPrice,
							priceAfter: other.exitPrice,
							before: t.pnl,
							after: other.pnl,
							delta: other.pnl - t.pnl,
						},
					];
		});
	// Secondary check only: same entry time, direction and actual fill, not necessarily size.
	const resized = removed.flatMap((t) => {
		const other = added.find(
			(x) =>
				x.productId === t.productId &&
				x.entry === t.entry &&
				x.side === t.side &&
				x.entryPrice === t.entryPrice,
		);
		return other
			? [
					{
						productId: t.productId,
						entry: t.entry,
						side: t.side,
						quantityBefore: t.quantity,
						quantityAfter: other.quantity,
						sameExit: t.exit === other.exit && t.exitPrice === other.exitPrice,
						before: t.pnl,
						after: other.pnl,
					},
				]
			: [];
	});
	const pairedDelta = changed.reduce((n, c) => n + c.delta, 0);
	expect(pairedDelta + sum(added) - sum(removed)).toBeCloseTo(
		sum(after) - sum(before),
		7,
	);
	return {
		matched: before.length - removed.length,
		unmatchedBefore: { count: removed.length, pnl: sum(removed) },
		resized,
		unmatchedAfter: { count: added.length, pnl: sum(added) },
		pairedDelta,
		avoidedLosses: changed.filter((c) => c.before < 0 && c.after >= 0).length,
		smallerLosses: changed.filter((c) => c.before < c.after && c.after < 0)
			.length,
		reducedWins: changed.filter((c) => c.before > 0 && c.delta < 0).length,
		changed,
	};
}
function firstChange(before, after) {
	const decision = ({ order, admission, rejection }) => ({
		order,
		admission,
		rejection,
	});
	for (const [i, row] of before.entries()) {
		const next = after[i];
		if (next.productId !== row.productId || next.closeAt !== row.closeAt)
			throw Error("GRID");
		if (JSON.stringify(decision(row)) !== JSON.stringify(decision(next)))
			return {
				productId: row.productId,
				closeAt: row.closeAt,
				before: decision(row),
				after: decision(next),
			};
	}
	return null;
}
async function execute(engine, arm, mode) {
	const events = [];
	const record = (productId, closeAt, close, prior, stopLossPrice) =>
		events.push({ productId, closeAt, close, prior, stopLossPrice });
	const rows = await engine(
		mode === "OFF" ? arm : { ...arm, breakEvenDiagnostic: { mode, record } },
	);
	return { events, rows };
}
const output = process.env.PAPER_BREAK_EVEN_REPORT;
test.skipIf(!output)(
	"P1.5a V3 — repeated independent paper and mirror vs frozen A0",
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
		expect(input.datasetHash).toBe(control.reference.datasetHash);
		expect(input.configHash).toBe(control.reference.configHash);
		const versions = breakoutVersions("break-even");
		const arms = {};
		let reference;
		let firstChangedDecision;
		let paired;
		for (const mode of ["OFF", "NET_AT_CLOSE"]) {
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
			expect(agent.events).toEqual(replay.events);
			const summary = summarizeArm(arm, replay.rows, result, traceHashes);
			const trades = closedTrades(replay.rows);
			expect(trades).toHaveLength(summary.portfolio.closed);
			expect(sum(trades)).toBeCloseTo(summary.portfolio.pnl, 7);
			if (mode === "OFF") {
				expect(summary).toEqual(control.arms.A0_5M_LIVE);
				reference = { rows: replay.rows, trades };
			} else {
				firstChangedDecision = firstChange(reference.rows, replay.rows);
				paired = attribution(reference.trades, trades);
			}
			const repeated = {};
			for (const [name, engine] of Object.entries({
				agent: runAgent,
				replay: replayMirror,
			})) {
				const again = await execute(engine, arm, mode);
				expect(again.events).toEqual(agent.events);
				repeated[name] = fingerprint(again.rows);
			}
			expect(repeated).toEqual(traceHashes);
			arms[mode] = {
				...summary,
				repeated,
				directions: directions(trades),
				tightenings: agent.events.length,
				events: agent.events,
			};
		}
		expect(breakoutVersions("break-even")).toEqual(versions);
		const report = {
			scope: "DESCRIPTIVE_ONLY",
			reference: control.reference,
			versions,
			firstChangedDecision,
			paired,
			arms,
		};
		writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, {
			flag: "wx",
		});
	},
	300000,
);
