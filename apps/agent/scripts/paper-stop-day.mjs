import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import {
	STOP_DAY as grid,
	preparePaperStopDay,
	resolvePaperStopDayMetrics,
} from "@dodash/models";
import { dayBatches, daySteps } from "./paper-stop-day-engine.mjs";
import { createDayObserver } from "./paper-stop-day-observer.mjs";
import { createDayJournal, openDayJournal } from "./paper-stop-day-storage.mjs";

const digest = (text) => createHash("sha256").update(text).digest("hex");
function restore({ steps, state }) {
	const observer = createDayObserver();
	const batches = dayBatches();
	const histories = {};
	for (const [i, step] of steps.entries()) {
		const { book, decisions } = step;
		for (const [j, { productId: id, candles }] of batches[i].series.entries()) {
			const p = book.pockets[id],
				row = decisions[j];
			histories[id] = i
				? [...histories[id].slice(1), candles.at(-1)]
				: candles.slice(1);
			if (!same(histories[id], book.candles[id]))
				throw Error("INVALID_HISTORY");
			if (
				!Number.isFinite(row.cash) ||
				row.cash !== p.portfolio.cash ||
				row.positionQuantity !== p.portfolio.positionQuantity ||
				row.averagePrice !== p.portfolio.averagePrice ||
				row.equity !== book.equity[id] ||
				!same(row.protection, p.protection) ||
				(p.pending?.clientOrderId ?? null) !==
					(row.dueAt === null ? null : row.order?.clientOrderId)
			)
				throw Error("INVALID_BALANCE");
		}
		observer.push(step);
	}
	const { reads, shared } = observer.snapshot();
	if (reads !== state.totals.reads || shared !== state.totals.shared)
		throw Error("INVALID_OBSERVATIONS");
	return observer;
}
function report(file) {
	const journal = openDayJournal(file, true);
	try {
		const snapshot = journal.snapshot();
		const { state, head, steps } = snapshot;
		if (state.status !== "ended") throw Error("INCOMPLETE_DAY");
		const { trades, open, pending, missing } = restore(snapshot).snapshot();
		const metrics = resolvePaperStopDayMetrics(trades);
		if (!metrics.ok) throw Error(metrics.code);
		const { book, decisions } = steps.at(-1);
		const initial = grid.initialUsdPerProduct * grid.products.length;
		const cash = decisions.reduce((n, row) => n + row.cash, 0);
		const equity = grid.products.reduce((n, id) => n + book.equity[id], 0);
		const fees = grid.products.reduce((n, id) => n + book.pockets[id].fees, 0);
		const markedNet = equity - initial;
		const charged =
			metrics.entryFees +
			metrics.exitFees +
			open.reduce((n, item) => n + item.entry.fee, 0);
		if (
			!Number.isFinite(markedNet) ||
			!Number.isFinite(fees) ||
			Math.abs(charged - fees) > 1e-8 ||
			(!open.length && Math.abs(markedNet - metrics.paperNet) > 1e-8)
		)
			throw Error("INVALID_BALANCE");
		return {
			runId: grid.localId,
			transport: grid.transport,
			manifestSha256: digest(JSON.stringify(grid)),
			head,
			state,
			missing,
			initial,
			cash,
			equity,
			fees,
			markedNet,
			open,
			pending,
			metrics,
		};
	} finally {
		journal.close();
	}
}
async function advance(journal, limit) {
	const snapshot = journal.snapshot();
	let { state } = snapshot;
	if (state.status !== "waiting") throw Error("NOT_RESUMABLE");
	const observer = restore(snapshot);
	const iterator = daySteps(snapshot.steps.at(-1)?.book ?? null, limit);
	try {
		while (state.cursor < limit) {
			const revision = state.cursor + 1;
			state = journal.append({
				type: "TICK",
				runId: grid.localId,
				now: state.dueAt,
				revision,
			});
			if (state.status !== "pending") throw Error(state.code);
			const { value: step } = await iterator.next();
			const { closeAt } = step.book;
			state = journal.append(
				{
					type: "COMMIT",
					revision,
					closeAt,
					publishedAt: closeAt + grid.publicationDelayMs,
					decisions: step.decisions.length,
					...observer.push(step),
				},
				step,
			);
			if (state.cursor !== revision) throw Error(state.code);
		}
	} finally {
		await iterator.return();
	}
}
export async function runDay(args) {
	const [command, file] = args;
	if (command === "prepare" && args.length === 1) {
		const plan = preparePaperStopDay(Date.now());
		return { ...plan, manifestSha256: digest(plan.candidate) };
	}
	if (
		args.length !== 2 ||
		!file ||
		!["simulate", "resume", "report"].includes(command)
	)
		throw Error("INVALID_COMMAND");
	if (command === "simulate") {
		const journal = createDayJournal(file);
		try {
			journal.append({
				type: "SIMULATE",
				runId: grid.localId,
				now: grid.startAt - 1,
				revision: 0,
			});
			// Discard the actor, engine and observer while the SOL LIMIT is outstanding.
			await advance(journal, 11);
		} finally {
			journal.close();
		}
	}
	if (command !== "report") {
		const journal = openDayJournal(file);
		try {
			await advance(journal, grid.count);
		} finally {
			journal.close();
		}
	}
	return report(file);
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	try {
		const result = await runDay(process.argv.slice(2));
		console.log(JSON.stringify(result, null, 2));
		if (process.argv[2] === "prepare") process.exitCode = 2;
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
