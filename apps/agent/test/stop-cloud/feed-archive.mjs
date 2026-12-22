// Offline witness only: node apps/agent/test/stop-cloud/feed-archive.mjs
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
	readStopSnapshot,
	replayStopMarket,
} from "../../scripts/paper-stop-market.mjs";

const archive = new URL(
	"../../../../docs/analysis/evidence-paper-stop-market-2026-12-21.json",
	import.meta.url,
);
const digest =
	"d73ed5906f08f5511074956db1d3d1999029488ca3fcf848de5025c5a578bcaa";

async function replayFrame(frame) {
	const { coin, slotAt, sentAt, receivedAt, raw } = frame;
	if (!raw) throw Error("MISSING_BOOK");
	// The two clock reads are independent for each of the four parallel captures.
	const clock = [sentAt, receivedAt];
	let calls = 0;
	const result = await readStopSnapshot(coin, slotAt, {
		now: () => clock.shift(),
		request: async (_url, { body }) => {
			if (
				++calls !== 1 ||
				!isDeepStrictEqual(JSON.parse(body), { type: "l2Book", coin })
			)
				throw Error("INVALID_REQUEST");
			return Response.json(raw);
		},
	});
	if (calls !== 1 || clock.length || !isDeepStrictEqual(result, frame))
		throw Error("FRAME_MISMATCH");
	return result;
}

export async function replayStopFeedArchive(bytes = readFileSync(archive)) {
	const { capture, report } = JSON.parse(bytes.toString("utf8"));
	if (
		!Array.isArray(capture?.frames) ||
		capture.frames.length !== 12 ||
		capture.frames.some((batch) => !Array.isArray(batch) || batch.length !== 4)
	)
		throw Error("INVALID_ARCHIVE");
	const frames = [];
	for (const batch of capture.frames)
		frames.push(await Promise.all(batch.map(replayFrame)));
	// Reuse P2.0s for grid, increasing book times, liquidity and both observation cadences.
	const replay = replayStopMarket({ start: capture.start, frames });
	if (!replay.complete || !isDeepStrictEqual(replay, report))
		throw Error("REPORT_MISMATCH");
	// A deep level not consumed by a probe may change without changing the report.
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	if (sha256 !== digest) throw Error("ARCHIVE_MISMATCH");
	return {
		source: "P2.0s",
		sha256,
		start: capture.start,
		lastSlot: frames.at(-1)[0].slotAt,
		frames: frames.flat().length,
		valid: replay.valid,
		complete: replay.complete,
		reportMatches: true,
	};
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	if (process.argv.length !== 2) throw Error("OFFLINE_ONLY");
	console.log(JSON.stringify(await replayStopFeedArchive()));
}
