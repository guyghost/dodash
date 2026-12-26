import { createHash } from "node:crypto";
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ABC_PROTOCOL } from "@dodash/models";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import {
	advanceMarketWindow,
	computeMarketWindow,
	marketWindowNextHash,
	marketWindowSourceHash,
	settleWindow,
	verifyMarketWindow,
} from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

const start = Date.UTC(2027, 0, 9, 12, 1),
	first = windowCandles(start, 12),
	second = windowCandles(start, 13);
const hash = (v) =>
	createHash("sha256").update(JSON.stringify(v)).digest("hex");
const temp = () => mkdtempSync(join(tmpdir(), "window-engine-"));
const root = temp(),
	remove = (dir) => rmSync(dir, { recursive: true, force: true });
function copy() {
	const dir = temp();
	onTestFinished(() => remove(dir));
	cpSync(root, dir, { recursive: true });
	return dir;
}
let prefix, events, result;
function observations(contact) {
	const {
		sourceHash,
		checkpointHash,
		traceHash,
		bookHash,
		step: { book },
	} = prefix;
	const journal = [{ type: "START", now: start }];
	for (const productId of ABC_PROTOCOL.products) {
		const event = { now: start, productId, revision: 12 };
		journal.push(
			{ ...event, type: "RESERVE" },
			{ ...event, type: "RESULT", ok: true },
		);
	}
	journal.push(
		{ type: "GRID_VERIFIED", hash: sourceHash, now: start },
		{
			type: "PUBLISHED",
			now: start,
			hash: bookHash,
			book,
			checkpointHash,
			traceHash,
		},
	);
	const productId = "SOL-USD",
		p = book.pockets[productId];
	const bid = Math.floor(p.protection.stopLossPrice) + (contact ? 0 : 2);
	for (let slotAt = start + 5000; slotAt < start + 240000; slotAt += 5000) {
		const level = (price, size) => ({
			px: String(price),
			sz: String(size),
			n: 1,
		});
		const raw = {
			coin: "SOL",
			time: slotAt,
			levels: [
				[level(bid, p.portfolio.positionQuantity / 2), level(bid - 1, 10000)],
				[level(bid + 1, 10000)],
			],
		};
		journal.push(
			{ type: "RESERVE_L2", productId, slotAt, now: slotAt },
			{
				type: "BOOK",
				productId,
				slotAt,
				raw,
				sentAt: slotAt,
				receivedAt: slotAt + 10,
				now: slotAt + 10,
			},
		);
		if (contact) break;
	}
	journal.push({ type: "SEAL", now: journal.at(-1).now });
	return journal;
}
async function price(dir, journal) {
	const { book, fills } = await settleWindow(dir, journal);
	return [
		...journal,
		{ type: "SETTLED", now: journal.at(-1).now, hash: hash(book), fills },
	];
}
beforeAll(async () => {
	prefix = await computeMarketWindow(start, first, root);
	events = await price(root, observations(true));
	result = await advanceMarketWindow(root, events, second);
}, 180000);
afterAll(() => remove(root));
it("binds the complete C12 step and multi-level sale to offline restart and full C13 replay", async () => {
	expect(prefix.bookHash).toBe(hash(prefix.step));
	expect(prefix.sourceHash).toBe(marketWindowSourceHash(start, first));
	expect(events.at(-1).fills).toHaveLength(1);
	const [sale] = events.at(-1).fills;
	const bid = Number(events.find((e) => e.type === "BOOK").raw.levels[0][0].px);
	expect(sale.price).toBeCloseTo(bid - 0.5, 10);
	expect(sale.quantity).toBe(
		prefix.step.book.pockets["SOL-USD"].portfolio.positionQuantity,
	);
	expect(result.step.book.revision).toBe(13);
	expect(result.nextSourceHash).toBe(marketWindowNextHash(root, second));
	expect(await verifyMarketWindow(root, events, result.nextSourceHash)).toEqual(
		{ fullHash: hash(result.step), resumedHash: result.bookHash },
	);
}, 180000);
it("checks the raw second response against the journal even if only unused n changed", async () => {
	const dir = copy(),
		path = join(dir, "engine-13.json"),
		record = JSON.parse(readFileSync(path, "utf8"));
	await expect(verifyMarketWindow(dir, events, undefined)).rejects.toThrow(
		"MISMATCH",
	);
	record.responses[0][1].n++;
	writeFileSync(path, JSON.stringify(record));
	await expect(
		verifyMarketWindow(dir, events, result.nextSourceHash),
	).rejects.toThrow("MISMATCH");
});
function withoutSales(journal) {
	return [
		...journal,
		{
			type: "SETTLED",
			now: journal.at(-1).now,
			hash: hash(prefix.step.book),
			fills: [],
		},
	];
}
it("ordinary C13 requires full coverage when there is no sale", async () => {
	const dir = copy();
	rmSync(join(dir, "engine-13.json"));
	const journal = observations(false);
	const missed = structuredClone(journal),
		{ productId, slotAt, now } = missed[12];
	missed[12] = { type: "MISS", productId, slotAt, now };
	const thin = observations(true);
	thin[12].raw.levels[0].pop();
	for (const veto of [missed, thin])
		await expect(
			advanceMarketWindow(dir, withoutSales(veto), second),
		).rejects.toThrow("INVALID_JOURNAL");
	const ordinary = await advanceMarketWindow(
		dir,
		withoutSales(journal),
		second,
	);
	expect(ordinary.step.book.revision).toBe(13);
	expect(ordinary.bookHash).not.toBe(result.bookHash);
}, 180000);
it("rejects a rehashed but economically forged prefix before settlement", async () => {
	const dir = copy(),
		path = join(dir, "engine-trace.json"),
		manifest = JSON.parse(readFileSync(path, "utf8"));
	manifest.prefix[0].decisions[0].cash++;
	const read = (n) =>
		JSON.parse(readFileSync(join(dir, `engine-${n}.json`), "utf8"));
	manifest.traceHash = hash([...manifest.prefix, read(11).step, read(12)]);
	writeFileSync(path, JSON.stringify(manifest));
	const journal = observations(true);
	journal.find((e) => e.type === "PUBLISHED").traceHash = manifest.traceHash;
	await expect(settleWindow(dir, journal)).rejects.toThrow("MISMATCH");
}, 180000);
it("rejects revised wire overlap and malformed new candles", () => {
	for (const key of ["n", "t", "T"]) {
		const raw = structuredClone(second);
		raw[0][key === "n" ? 0 : 1][key]++;
		expect(() => marketWindowNextHash(root, raw)).toThrow("INVALID_SOURCE");
	}
});
it("refuses substituted publication, levels and a repeated settlement", async () => {
	for (const alter of [
		(j) => {
			j.find((e) => e.type === "PUBLISHED").book.pockets["SOL-USD"].fees++;
		},
		(j) => {
			j.find((e) => e.type === "BOOK").raw.levels[0][0].sz = "0.0000001";
		},
		(j) => j.push(j.at(-1)),
	]) {
		const changed = structuredClone(events);
		alter(changed);
		await expect(advanceMarketWindow(root, changed, second)).rejects.toThrow(
			"INVALID_JOURNAL",
		);
	}
});
