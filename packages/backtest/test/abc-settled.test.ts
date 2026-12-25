import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Candle } from "@dodash/domain";
import {
	computeIndicators,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import type { StopSettlementState } from "@dodash/models";
import { beforeAll, expect, it } from "vitest";
import {
	abcConfig,
	type PaperAbcBook,
	stepPaperAbcBook,
	stepReconciledAbcBook,
	stepSettledAbcBook,
} from "../scripts/abc-book.js";
import { strategies } from "../scripts/parity-config.js";
import { prepareSettledSales } from "../src/replay.js";

// Exercise the real decision bytes rather than mocking the digest or depending on
// a developer's SQLite archive. Only the test executes the local synthetic CLIs.
const records = new Map<
	string,
	{ book: PaperAbcBook; state: StopSettlementState }
>();
const eth = "ETH-USD",
	xrp = "XRP-USD";
async function flat(book: PaperAbcBook) {
	const closedBatch: Record<string, Candle[]> = {},
		indicators: Record<string, IndicatorSnapshot[]> = {};
	for (const id of abcConfig.products) {
		const history = book.candles[id]!;
		const { close, volume } = history.at(-1)!;
		const bar = {
			start: book.closeAt,
			open: close,
			high: close,
			low: close,
			close,
			volume,
		};
		const result = await computeIndicators(
			[...history.slice(1), bar],
			abcConfig.indicators,
		);
		if (!result.ok) throw Error("INDICATORS");
		closedBatch[id] = [bar];
		indicators[id] = [result.value];
	}
	return { arm: "C" as const, closedBatch, indicators };
}
let market: Awaited<ReturnType<typeof flat>>;
beforeAll(async () => {
	const root = mkdtempSync(join(tmpdir(), "abc-settled-"));
	try {
		const run = (name: string, ...args: string[]) =>
			execFileSync(
				process.execPath,
				[
					join(
						import.meta.dirname,
						"../../../apps/agent/test/stop-container",
						`${name}-bench.mjs`,
					),
					...args,
				],
				{ stdio: "pipe", timeout: 240000 },
			);
		const base = join(root, "base"),
			source = join(root, "source"),
			out = join(root, "out");
		run("reconcile", base);
		run("portfolio", join(base, "settlement.sqlite"), source);
		run("settlement", source, out);
		const db = new DatabaseSync(join(out, "settlement.sqlite"), {
			readOnly: true,
		});
		try {
			for (const row of db
				.prepare("SELECT id,snapshot,state FROM settlement_batch")
				.all()) {
				records.set(String(row.id), {
					book: JSON.parse(String(row.snapshot)).book,
					state: JSON.parse(String(row.state)),
				});
			}
		} finally {
			db.close();
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
	market = await flat(records.get("control")!.book);
}, 300000);

it.each(["eth", "xrp", "both"])(
	"V2: %s admits 17 only, preserving prior trades and unsold positions",
	async (id) => {
		const { book, state } = records.get(id)!;
		const input = { ...market, previous: book };
		expect(await stepPaperAbcBook(input)).toBe("INVALID");
		expect(await stepReconciledAbcBook(input)).toBe("INVALID");
		const result = await stepSettledAbcBook(input, state);
		if (result === "INVALID") throw Error("STEP_17");
		expect(result.next.revision).toBe(17);
		expect(result.operations).toEqual([]);
		for (const product of abcConfig.products) {
			const before = book.pockets[product]!,
				after = result.next.pockets[product]!;
			expect(after.lastTradeAt).toBe(before.lastTradeAt);
			expect(after.portfolio).toEqual(before.portfolio);
			expect(after.protection).toEqual(before.protection);
			expect(after.fees).toBe(before.fees);
			expect(after.realizedPnl).toBe(before.realizedPnl);
		}
		const next = { previous: result.next, ...(await flat(result.next)) };
		expect(await stepSettledAbcBook(next, state)).toBe("INVALID");
		expect(await stepPaperAbcBook(next)).toMatchObject({
			next: { revision: 18 },
		});
	},
	30000,
);

it("V2: a matching XRP book cannot promote shallow or a forged risk decision", async () => {
	const { book, state } = records.get("shallow")!;
	const valid = records.get("xrp")!;
	expect(book).toEqual(valid.book);
	const input = { previous: book, ...market };
	expect(await stepSettledAbcBook(input, state)).toBe("INVALID");
	expect(
		await stepSettledAbcBook(input, {
			...state,
			id: "xrp",
			status: "ended",
			code: "ENDED",
		}),
	).toBe("INVALID");
	expect(
		await stepSettledAbcBook(input, {
			...valid.state,
			risk: { ...valid.state.risk!, dailyPnl: 0 },
		}),
	).toBe("INVALID");
	expect(await stepSettledAbcBook(input, records.get("both")!.state)).toBe(
		"INVALID",
	);
	const control = records.get("control")!;
	expect(
		await stepSettledAbcBook(
			{ ...market, previous: control.book },
			control.state,
		),
	).toBe("INVALID");
	expect(
		await stepPaperAbcBook({ ...market, previous: control.book }),
	).toMatchObject({ next: { revision: 17 } });
});

it("V2: binds all pockets, product keys, volume, price and exact step time", async () => {
	const { book, state } = records.get("both")!;
	const input = { previous: book, ...market };
	const btc = "BTC-USD";
	const previous = { ...book, equity: { ...book.equity, [btc]: 9999 } };
	expect(await stepSettledAbcBook({ ...input, previous }, state)).toBe(
		"INVALID",
	);
	const sold = book.pockets[eth]!;
	expect(
		await stepSettledAbcBook(
			{
				...input,
				previous: {
					...book,
					pockets: {
						...book.pockets,
						[eth]: { ...sold, lastTradeAt: book.closeAt + 31 },
					},
				},
			},
			state,
		),
	).toBe("INVALID");
	// Non-finite entry timestamps must not masquerade as null in the pinned bytes.
	const nonJson = {
		...book,
		pockets: { ...book.pockets, [eth]: { ...sold, enteredAt: Number.NaN } },
	};
	expect(await stepSettledAbcBook({ ...input, previous: nonJson }, state)).toBe(
		"INVALID",
	);
	const wrong = structuredClone(input);
	wrong.closedBatch["OTHER"] = wrong.closedBatch[xrp]!;
	delete wrong.closedBatch[xrp];
	expect(await stepSettledAbcBook(wrong, state)).toBe("INVALID");
	for (const key of ["volume", "high", "start"] as const) {
		const modified = structuredClone(input),
			bar = modified.closedBatch[btc]![0]!;
		modified.closedBatch[btc] = [{ ...bar, [key]: bar[key] + 1 }];
		expect(await stepSettledAbcBook(modified, state)).toBe("INVALID");
	}
});

it("V2: each sold pocket consumes one authorization even on a failed attempt", async () => {
	const { book, state } = records.get("both")!;
	const steps = await prepareSettledSales(JSON.stringify([book, state]));
	expect([...steps!.keys()]).toEqual([eth, xrp]);
	for (const id of [eth, xrp]) {
		const p = book.pockets[id]!;
		const window = [...book.candles[id]!.slice(1), ...market.closedBatch[id]!];
		const step = steps!.get(id)!;
		const call = (candles: Candle[]) =>
			step(
				p,
				candles,
				{
					...abcConfig,
					runId: p.runId,
					agentId: "parity",
					productId: p.productId,
					strategies: strategies(book.closeAt),
					paperSignalPolicy: abcConfig.policy,
				},
				market.indicators[id]![0]!,
				{
					warmup: abcConfig.warmup,
					marketMode: "PAPER_WAKE",
					passiveAnchor: "SETTLEMENT_CLOSE",
					dailyRiskMode: "PREVIOUS_MARK",
					priorStopMode: "STOP_FIRST",
					abc: { arm: "C", configHash: book.configHash, record() {} },
					async beforeStep() {},
					propose: () => null,
					commit() {},
				},
			);
		expect((await call(id === eth ? window : window.slice(1))).ok).toBe(
			id === eth,
		);
		expect((await call(window)).ok).toBe(false);
	}
});
