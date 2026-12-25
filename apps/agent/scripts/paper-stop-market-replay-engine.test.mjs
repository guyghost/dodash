import { createHash } from "node:crypto";
import {
	chmodSync,
	cpSync,
	lstatSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { syntheticCollectorResponses } from "./paper-stop-collector-fixture.mjs";
import {
	computeMarketReplay,
	marketReplaySourceHash,
	verifyMarketReplay,
} from "./paper-stop-market-replay-engine.mjs";

const start = Date.UTC(2026, 11, 25, 12, 1);
const delta = 2 * 86400000;
const responses = syntheticCollectorResponses(12, start - delta).map((rows) =>
	rows.map((r) => ({ ...r, t: r.t + delta, T: r.T + delta })),
);
const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
function temp() {
	const dir = mkdtempSync(join(tmpdir(), "market-replay-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}
const path = (dir, name) => join(dir, `engine-${name}.json`);
const read = (dir, name) => JSON.parse(readFileSync(path(dir, name), "utf8"));
const save = (dir, name, value) =>
	writeFileSync(path(dir, name), JSON.stringify(value));
let root, direct;
beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "direct-"));
	const raw = structuredClone(responses);
	const job = computeMarketReplay(start, raw, root);
	raw[0][0].n++;
	direct = await job;
}, 180000);
afterAll(() => {
	if (root) rmSync(root, { recursive: true, force: true });
});
function copy() {
	const dir = temp();
	cpSync(root, dir, { recursive: true });
	return dir;
}

it("V2: validates every warmup, connector, product and last candle before writing", async () => {
	const dir = temp();
	for (const edit of [
		(rows) => {
			rows[0][0].s = "OTHER";
		},
		(rows) => {
			rows[0][1].l = "0";
		},
		(rows) => {
			rows[1][201] = rows[1][200];
		},
		(rows) => {
			rows[2].pop();
		},
		(rows) => {
			rows[3][211].T++;
		},
		(rows) => {
			rows[3][211].n = -1;
		},
		(rows) => {
			rows[3][211].v = "0".repeat(262145);
		},
		(rows) => {
			rows.reverse();
		},
		(rows) => {
			rows.push([]);
		},
	]) {
		const raw = structuredClone(responses);
		edit(raw);
		await expect(computeMarketReplay(start, raw, dir)).rejects.toThrow(
			/^INVALID_SOURCE$/,
		);
	}
	for (const now of [start - 1, start + 60001])
		expect(() => marketReplaySourceHash(now, responses)).toThrow(
			"INVALID_SOURCE",
		);
	expect(marketReplaySourceHash(start + 60000, responses)).toMatch(
		/^[a-f0-9]{64}$/,
	);
	expect(readdirSync(dir)).toEqual([]);
});

it("V2: the private 11 checkpoint retains the pending limit, 12 fills it and only its protection is published", () => {
	const saved = read(root, "11"),
		last = read(root, "12"),
		manifest = read(root, "trace");
	expect(saved.step.book.revision).toBe(11);
	expect(saved.step.book.pockets["SOL-USD"].pending.type).toBe("LIMIT");
	expect(last.book.revision).toBe(12);
	expect(
		last.operations.some(
			(op) => op.product === "SOL-USD" && op.settlement?.outcome === "FILLED",
		),
	).toBe(true);
	expect(direct.positions).toEqual({
		"BTC-USD": null,
		"ETH-USD": null,
		"SOL-USD": {
			side: "LONG",
			quantity: expect.any(Number),
			enteredAt: expect.any(Number),
			stop: expect.any(Number),
		},
		"XRP-USD": null,
	});
	expect(direct.sourceHash).toBe(digest({ start, responses }));
	expect(direct.checkpointHash).toBe(digest(saved));
	expect(direct.bookHash).toBe(digest(last));
	expect(direct.traceHash).toBe(digest([...manifest.prefix, saved.step, last]));
	for (const name of readdirSync(root))
		expect(lstatSync(join(root, name)).mode & 0o777).toBe(0o600);
});
it("V2: the offline child verifies resumed and complete C, returning hashes only", async () => {
	const { positions, ...hashes } = direct;
	expect(await verifyMarketReplay(root)).toEqual({
		...hashes,
		resumedHash: direct.bookHash,
		fullHash: direct.bookHash,
	});
}, 250000);
it("V2: never overwrites files or uses a non-private directory", async () => {
	const dir = temp();
	save(dir, "11", "private-canary");
	await expect(computeMarketReplay(start, responses, dir)).rejects.toThrow(
		/^INVALID_JOURNAL$/,
	);
	expect(readdirSync(dir)).toEqual(["engine-11.json"]);
	expect(read(dir, "11")).toBe("private-canary");
	const publicDir = temp();
	chmodSync(publicDir, 0o755);
	await expect(
		computeMarketReplay(start, responses, publicDir),
	).rejects.toThrow(/^INVALID_JOURNAL$/);
	expect(readdirSync(publicDir)).toEqual([]);
});
it.each(["source", "11", "12", "trace"])(
	"V2: rejects changed %s evidence, including unused wire columns and private economic fields",
	async (name) => {
		const dir = copy(),
			value = read(dir, name);
		if (name === "source") value.responses[3][0].n++;
		if (name === "11") value.step.book.pockets["SOL-USD"].pending.quantity++;
		if (name === "12") value.operations = [];
		if (name === "trace") value.prefix[0].decisions[0].cash++;
		save(dir, name, value);
		await expect(verifyMarketReplay(dir)).rejects.toThrow(/^INVALID_JOURNAL$/);
	},
	30000,
);
it("V2: a rehashed removed fill fails the resumed 11 to 12 comparison", async () => {
	const dir = copy(),
		manifest = read(dir, "trace"),
		last = read(dir, "12");
	last.operations = [];
	manifest.bookHash = digest(last);
	manifest.traceHash = digest([...manifest.prefix, read(dir, "11").step, last]);
	save(dir, "12", last);
	save(dir, "trace", manifest);
	await expect(verifyMarketReplay(dir)).rejects.toThrow(/^MISMATCH$/);
}, 250000);
it("V2: even a rehashed alteration to an intermediate decision fails the full replay", async () => {
	const dir = copy(),
		manifest = read(dir, "trace");
	manifest.prefix[0].decisions[0].cash++;
	manifest.traceHash = digest([
		...manifest.prefix,
		read(dir, "11").step,
		read(dir, "12"),
	]);
	save(dir, "trace", manifest);
	await expect(verifyMarketReplay(dir)).rejects.toThrow(/^MISMATCH$/);
}, 250000);
