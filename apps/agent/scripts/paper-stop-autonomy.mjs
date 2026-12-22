import { pathToFileURL } from "node:url";
import { inspectPaperStopAutonomy, STOP_DAY } from "@dodash/models";
import { autonomySource } from "./paper-stop-autonomy-source.mjs";
import {
	createAutonomyJournal,
	openAutonomyJournal,
} from "./paper-stop-autonomy-storage.mjs";
import { simulateAutonomy } from "./paper-stop-autonomy-transport.mjs";

function read(file, { plan, head, reference }, now) {
	const journal = openAutonomyJournal(file, plan, head, true);
	try {
		const { state, seq, head: tip } = journal.snapshot();
		if (now !== undefined)
			return {
				watch: inspectPaperStopAutonomy(state, plan, now),
				code: state.code,
				cursor: state.cursor,
				seq,
				tip,
			};
		if (state.status !== "ended") throw Error("INCOMPLETE");
		const { totals } = state;
		if (
			totals.candles !== STOP_DAY.maxCandlePosts ||
			totals.reads + totals.skipped !== plan.length - totals.candles ||
			totals.shared !== plan.filter((a) => a.shared).length ||
			totals.ok + totals.missing !== plan.length ||
			totals.skipped !== 0 ||
			totals.missing !== 1
		)
			throw Error("INVALID_TOTALS");
		return {
			version: "P2.1g-v1",
			runId: `${STOP_DAY.localId}:transport`,
			transport: STOP_DAY.transport,
			reference,
			head,
			tip,
			seq,
			status: state.status,
			batches: STOP_DAY.count,
			candleRows: STOP_DAY.maxCandleRows,
			attempts: state.cursor,
			totals,
			inFlight: state.inFlight.length,
			finishedAt: state.lastAt,
		};
	} finally {
		journal.close();
	}
}
export async function runAutonomy(args) {
	const [command, day, file, stamp] = args;
	const inspect = command === "inspect";
	if (
		!["simulate", "resume", "report", "inspect", "stop"].includes(command) ||
		args.length !== (inspect ? 4 : 3) ||
		!day ||
		!file ||
		day.startsWith("-") ||
		file.startsWith("-") ||
		(inspect && (!/^\d+$/.test(stamp) || !Number.isSafeInteger(Number(stamp))))
	)
		throw Error("INVALID_COMMAND");
	if (inspect) {
		try {
			return read(file, await autonomySource(day), Number(stamp));
		} catch {
			return { watch: "UNAVAILABLE" };
		}
	}
	const source = await autonomySource(day);
	const { plan, head } = source;
	if (command === "report") return read(file, source);
	if (command === "stop") {
		const control = openAutonomyJournal(file, plan, head, "stop");
		try {
			const { state } = control.snapshot();
			if (state.status !== "running") throw Error("NOT_RUNNING");
			const stopped = control.append({ type: "STOP", now: state.lastAt });
			return {
				status: stopped.status,
				code: stopped.code,
				cursor: stopped.cursor,
			};
		} finally {
			control.close();
		}
	}
	if (command === "simulate") {
		const first = createAutonomyJournal(file, plan, head);
		try {
			first.append({ type: "SIMULATE", now: STOP_DAY.firstDueAt - 1 });
			// The first four candle requests settle before the second wake.
			simulateAutonomy(first, source, STOP_DAY.products.length);
		} finally {
			first.close();
		}
	}
	const writer = openAutonomyJournal(file, plan, head);
	try {
		simulateAutonomy(writer, source);
	} finally {
		writer.close();
	}
	return read(file, source);
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	try {
		const result = await runAutonomy(process.argv.slice(2));
		console.log(JSON.stringify(result, null, 2));
		if (["STALE", "FAILED", "STOPPED", "UNAVAILABLE"].includes(result.watch))
			process.exitCode = 2;
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
