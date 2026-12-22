import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import {
	autonomyL2Delay,
	resolvePaperStopPublication,
	resolvePublishedStopAt,
	STOP_DAY,
} from "@dodash/models";
import { publicationSource } from "./paper-stop-publication-source.mjs";
import { measureStopPublication } from "./paper-stop-publication-timing.mjs";

function project({ book, decisions }) {
	const positions = Object.fromEntries(
		decisions.map(({ productId, positionQuantity, protection }) => [
			productId,
			protection
				? {
						side: protection.side,
						quantity: Math.abs(positionQuantity),
						enteredAt: protection.enteredAt,
						stop: protection.stopLossPrice,
					}
				: null,
		]),
	);
	return { revision: book.revision, closeAt: book.closeAt, positions };
}
export function publicationReport(
	{ steps, plan, results, head, tip, cancelled },
	timing,
) {
	if (timing.head !== head || timing.tip !== tip)
		throw Error("INVALID_WITNESS");
	const { measurements } = timing;
	const resolved = resolvePaperStopPublication({
		plan,
		results,
		measurements,
		rows: steps.map(project),
	});
	if (!resolved.ok) throw Error(resolved.code);
	const { calendar } = resolved;
	const replies = new Map(results.map((r) => [r.index, r]));
	const first = new Map();
	for (const r of results) {
		const a = plan[r.index];
		if (a.kind === "CANDLE" && !first.has(a.revision))
			first.set(a.revision, r.now);
	}
	const counts = {
		sameRevision: 0,
		previousRevision: 0,
		flat: 0,
		changedStop: 0,
		beforeFirstCandle: 0,
		discarded: 0,
	};
	const exceptions = [];
	for (const [index, a] of plan.entries()) {
		if (a.kind !== "L2") continue;
		const { revision, productId, sendAt } = a;
		const result = replies.get(index);
		const receivedAt = result.outcome === "OK" ? result.now : null;
		const active = resolvePublishedStopAt({
			calendar,
			productId,
			sendAt,
			receivedAt,
		});
		const expected = calendar[revision - 1].positions[productId];
		if (
			!expected ||
			!["ACTIVE", "FLAT", "DISCARD"].includes(active.code) ||
			active.revision > revision
		)
			throw Error("INVALID_DISPATCH");
		if (active.code === "FLAT") counts.flat++;
		else if (active.revision === revision) counts.sameRevision++;
		else {
			counts.previousRevision++;
			if (active.position.stop !== expected.stop) counts.changedStop++;
		}
		if (sendAt < first.get(revision)) counts.beforeFirstCandle++;
		if (active.code === "DISCARD") counts.discarded++;
		if (active.revision !== revision || active.code !== "ACTIVE")
			exceptions.push({
				index,
				productId,
				sendAt,
				receivedAt,
				plannedRevision: revision,
				plannedStop: expected.stop,
				dispatchRevision: active.revision,
				dispatchStop: active.position?.stop ?? null,
				code: active.code,
			});
	}
	// An unissued slot has no reply. Query the published state at dispatch only.
	const unissued = cancelled.map(({ slotAt, productId, revision }) => {
		const sendAt = slotAt + autonomyL2Delay(slotAt, productId);
		const active = resolvePublishedStopAt({
			calendar,
			productId,
			sendAt,
			receivedAt: sendAt,
		});
		if (!["ACTIVE", "FLAT"].includes(active.code))
			throw Error("INVALID_CANCELLATION");
		return {
			productId,
			sendAt,
			revocationRevision: revision,
			revokedAt: calendar[revision - 1].publishedAt,
			dispatchRevision: active.revision,
			dispatchStop: active.position?.stop ?? null,
		};
	});
	const publications = calendar
		.filter((p) => p.publishedAt !== null)
		.map(({ revision, readyAt, publishedAt }) => ({
			revision,
			readyAt,
			publishedAt,
		}));
	return {
		version: "P2.1h",
		transport: STOP_DAY.transport,
		head,
		tip,
		measurements,
		publications,
		batches: calendar.length,
		dispatches: plan.length - STOP_DAY.maxCandlePosts,
		counts,
		exceptions,
		unissued,
	};
}
export async function runPublication(args) {
	const [mode, day, file, record] = args;
	if (
		!["measure", "verify"].includes(mode) ||
		args.length !== (mode === "measure" ? 3 : 4) ||
		args.slice(1).some((s) => !s || s.startsWith("-"))
	)
		throw Error("INVALID_COMMAND");
	const source = await publicationSource(day, file);
	if (mode === "measure")
		return publicationReport(source, {
			head: source.head,
			tip: source.tip,
			measurements: await measureStopPublication(source.steps),
		});
	const saved = JSON.parse(readFileSync(record, "utf8"));
	const report = publicationReport(source, saved);
	if (!same(report, saved)) throw Error("INVALID_REPORT");
	return report;
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	try {
		console.log(
			JSON.stringify(await runPublication(process.argv.slice(2)), null, 2),
		);
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
