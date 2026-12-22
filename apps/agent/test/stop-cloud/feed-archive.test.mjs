import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { replayStopFeedArchive } from "./feed-archive.mjs";

const cli = fileURLToPath(new URL("./feed-archive.mjs", import.meta.url));
const original = readFileSync(
	new URL(
		"../../../../docs/analysis/evidence-paper-stop-market-2026-12-21.json",
		import.meta.url,
	),
	"utf8",
);
const expected = {
	source: "P2.0s",
	sha256: "d73ed5906f08f5511074956db1d3d1999029488ca3fcf848de5025c5a578bcaa",
	start: Date.UTC(2026, 11, 21, 10, 15),
	lastSlot: Date.UTC(2026, 11, 21, 10, 15, 55),
	frames: 48,
	valid: 48,
	complete: true,
	reportMatches: true,
};

it("V3: replays the original 48 L2 responses without a network request or an economic comparison", async () => {
	const fetch = vi.fn(() => {
		throw Error("NETWORK_FORBIDDEN");
	});
	vi.stubGlobal("fetch", fetch);
	const replies = vi.spyOn(Response, "json");
	try {
		expect(await replayStopFeedArchive()).toEqual(expected);
		expect(fetch).not.toHaveBeenCalled();
		const { capture } = JSON.parse(original);
		expect(replies.mock.calls.map(([raw]) => raw)).toEqual(
			capture.frames.flat().map((frame) => frame.raw),
		);
	} finally {
		replies.mockRestore();
		vi.unstubAllGlobals();
	}
});

it.each([
	["missing slot", ({ capture }) => capture.frames.pop(), "INVALID_ARCHIVE"],
	[
		"missing book",
		({ capture }) => delete capture.frames[0][0].raw,
		"MISSING_BOOK",
	],
	[
		"stale book",
		({ capture }) => {
			const f = capture.frames[1][2];
			f.raw.time = f.receivedAt - 2001;
		},
		"FRAME_MISMATCH",
	],
	[
		"different reception time",
		({ capture }) => capture.frames[4][3].receivedAt++,
		"REPORT_MISMATCH",
	],
	[
		"different historical report",
		({ report }) => report.assets.BTC.tape[1].sellVwap++,
		"REPORT_MISMATCH",
	],
	[
		"unconsumed depth change",
		({ capture }) => capture.frames[0][0].raw.levels[0][19].n++,
		"ARCHIVE_MISMATCH",
	],
])("V3: rejects %s", async (_name, mutate, code) => {
	const data = JSON.parse(original);
	mutate(data);
	await expect(
		replayStopFeedArchive(Buffer.from(`${JSON.stringify(data)}\n`)),
	).rejects.toThrow(code);
});

it("V3: CLI returns only the summary, never accepts a capture mode", () => {
	const run = (...args) =>
		spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
	const ok = run();
	expect(ok.status).toBe(0);
	expect(JSON.parse(ok.stdout)).toEqual(expected);
	const refused = run("--public-once");
	expect(refused.status).not.toBe(0);
	expect(refused.stdout).toBe("");
	expect(refused.stderr).toContain("OFFLINE_ONLY");
});
