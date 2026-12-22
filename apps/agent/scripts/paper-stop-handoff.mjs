import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import {
	STOP_DAY as grid,
	resolvePaperStopHandoffMetrics,
} from "@dodash/models";
import { runDay } from "./paper-stop-day.mjs";
import { createHandoffObserver } from "./paper-stop-day-observer.mjs";
import { openDayJournal } from "./paper-stop-day-storage.mjs";

// Pin the entire historical report (including the economic journal head), not a mutable filename.
const witness =
	"e057fd2870a818d2284d9dc97550a79e70265471a2cc6bb5804fbf351ad83894";
const key = ({ productId, slotAt }) => `${productId}:${slotAt}`;
export async function replayStopHandoff(args) {
	return (await replayHandoffTrace(args)).report;
}
export async function replayHandoffTrace(args) {
	if (args.length !== 1 || !args[0] || args[0].startsWith("-"))
		throw Error("INVALID_COMMAND");
	const [file] = args;
	const base = await runDay(["report", file]);
	if (
		createHash("sha256")
			.update(`${JSON.stringify(base, null, 2)}\n`)
			.digest("hex") !== witness
	)
		throw Error("INVALID_WITNESS");
	const journal = openDayJournal(file, true);
	try {
		const { head, steps } = journal.snapshot();
		if (head !== base.head || steps.length !== grid.count)
			throw Error("INVALID_PREFIX");
		const observer = createHandoffObserver();
		for (const step of steps) {
			const { reads, shared } = observer.push(step);
			if (
				reads > grid.maxFastPerBatch ||
				shared > grid.maxSlowPerBatch ||
				shared > reads
			)
				throw Error("INVALID_BUDGET");
		}
		const {
			trades,
			open,
			pending,
			reads,
			shared,
			missing,
			boundaries,
			attempts,
		} = observer.snapshot();
		const index = new Map(attempts.map((a) => [key(a), a]));
		if (
			index.size !== reads ||
			attempts.length !== reads ||
			attempts.filter((a) => a.shared).length !== shared ||
			new Set(boundaries.map(key)).size !== boundaries.length
		)
			throw Error("INVALID_COUNTS");
		const events = boundaries.map((b) => {
			const a = index.get(key(b));
			if (b.action === "CANCEL") {
				if (a) throw Error("INVALID_CANCELLATION");
				return b;
			}
			if (
				!a ||
				a.revision !== b.revision ||
				a.sentAt < b.publishedAt ||
				a.bookAt < b.publishedAt ||
				a.receivedAt >= Math.min(grid.endAt, b.publishedAt + grid.intervalMs)
			)
				throw Error("INVALID_RENEWAL");
			return { ...b, ...a };
		});
		const renewed = events.filter((e) => e.action === "RENEW").length;
		const before = {
			reads: base.state.totals.reads,
			shared: base.state.totals.shared,
			missing: base.missing,
		};
		if (
			reads !== before.reads + renewed ||
			shared !== before.shared + events.filter((e) => e.shared).length ||
			missing + events.length !== before.missing
		)
			throw Error("INVALID_COUNTS");
		const metrics = resolvePaperStopHandoffMetrics(trades);
		if (!metrics.ok) throw Error(metrics.code);
		if (
			!same(open, base.open) ||
			!same(pending, base.pending) ||
			metrics.paperNet !== base.metrics.paperNet ||
			metrics.closed !== base.metrics.closed ||
			metrics.entryFees !== base.metrics.entryFees ||
			metrics.exitFees !== base.metrics.exitFees
		)
			throw Error("INVALID_BALANCE");
		const report = {
			version: "P2.1f",
			transport: grid.transport,
			witness,
			head,
			batches: steps.length,
			decisions: base.state.totals.decisions,
			before,
			after: {
				reads,
				shared,
				missing,
				renewed,
				cancelled: events.length - renewed,
			},
			events,
			metrics,
		};
		return { report, attempts };
	} finally {
		journal.close();
	}
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	try {
		console.log(
			JSON.stringify(await replayStopHandoff(process.argv.slice(2)), null, 2),
		);
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
