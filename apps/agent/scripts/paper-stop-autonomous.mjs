import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import {
	autonomousGates,
	preparePaperStopAutonomous,
	STOP_DAY,
} from "@dodash/models";
import { verifyAutonomousArchive } from "./paper-stop-autonomous-audit.mjs";
import {
	createAccounts,
	digest,
	projectPositions,
	requireProof,
	simulationPlan,
} from "./paper-stop-autonomous-proof.mjs";
import { simulateAutonomous } from "./paper-stop-autonomous-runner.mjs";
import { fault } from "./paper-stop-autonomous-session.mjs";
import { openAutonomousStore } from "./paper-stop-autonomous-store.mjs";

// Reporting checks persisted evidence and the cash ledger. It cannot append a
// terminal, turn an interrupted run into a success, or issue a launch token.
export function reportAutonomous(file) {
	const store = openAutonomousStore(file, { readOnly: true });
	try {
		const { head, rows, acks, ackRoot } = store.doubleSnapshot();
		const s = head.state;
		requireProof(
			s.status === "ended" &&
				s.simulated &&
				s.code === "COMPLETE" &&
				!s.owner &&
				s.inFlight.length === 0,
			"INCOMPLETE",
		);
		const plan = simulationPlan(s.mode),
			finish = rows.at(-2),
			terminal = rows.at(-1);
		requireProof(
			s.hash === digest(plan) &&
				same(rows[0].payload, plan) &&
				finish.event.type === "FINISH" &&
				terminal.event.type === "RECONCILED",
		);
		const tip = {
			seq: finish.seq,
			head: finish.root,
			bookHash: s.bookHash,
			ackAt: finish.event.now,
		};
		requireProof(
			acks.length === finish.seq &&
				same(terminal.payload, {
					early: tip,
					cold: tip,
					ackRoot,
					closed: true,
				}),
		);
		const ledger = createAccounts();
		let candidate,
			book,
			watch = 0,
			rotations = 0,
			recoveries = 0,
			beforeClose = 0,
			duringCalculation = 0;
		for (const [i, row] of rows.entries()) {
			const { event: e, payload: p } = row;
			if (i < acks.length) requireProof(acks[i].time === e.now, "UNCERTAIN");
			if (e.type === "RECOVER") recoveries++;
			if (e.type === "WATCH") watch++;
			if (e.type === "RENEW") verifyAutonomousArchive(file, row, ++rotations);
			if (e.type === "CANDIDATE") {
				requireProof(digest(p.step) === e.hash);
				candidate = p.step;
			}
			if (e.type === "BOOK" && e.fillHash) {
				ledger.sale(p, e);
				book = p.book;
				if (e.receivedAt < row.state.closeAt) beforeClose++;
				if (row.state.status === "computing") duringCalculation++;
			}
			if (e.type === "PUBLISH") {
				requireProof(
					candidate &&
						same(e.positions, projectPositions(p.book)) &&
						digest(p.book) === e.hash,
				);
				book = p.book;
				ledger.publication(candidate, book, e.merged);
				candidate = null;
			}
		}
		const accounts = ledger.summary(book);
		requireProof(
			!candidate &&
				s.segment === rotations + 1 &&
				digest(book) === s.bookHash &&
				s.summary.sales === accounts.stops &&
				same(accounts, finish.payload.accounts),
		);
		return {
			version: plan.version,
			run: s.run,
			mode: s.mode,
			source: plan.source,
			clock: "INJECTED",
			arm: "NOT_AUTHORIZED",
			status: s.code,
			segments: s.segment,
			startAt: s.startAt,
			endAt: s.endAt,
			summary: s.summary,
			accounts,
			beforeClose,
			duringCalculation,
			watch,
			recoveries,
			rotations,
			proof: {
				rows: head.seq,
				receipts: acks.length,
				manifest: s.hash,
				root: head.root,
				ackRoot,
				book: s.bookHash,
				earlyAndCold: "MATCH",
			},
		};
	} finally {
		store.close();
	}
}
export async function runPaperStopAutonomous(args, signal) {
	const [command, path] = args;
	if (command === "prepare" && args.length === 1)
		return {
			state: preparePaperStopAutonomous(null, null, Date.now()),
			arm: "NOT_AUTHORIZED",
			remote: "UNVERIFIED",
			required: autonomousGates,
			exclusiveWith: STOP_DAY.runId,
			day: simulationPlan("DAY"),
			continuous: simulationPlan("CONTINUOUS"),
		};
	requireProof(
		args.length === 2 &&
			typeof path === "string" &&
			path.length > 0 &&
			[
				"simulate",
				"simulate-continuous",
				"resume",
				"report",
				"snapshot",
			].includes(command),
		"INVALID_COMMAND",
	);
	const file = resolve(path);
	// A persisted simulation instant is not an independent heartbeat. Expose
	// progress without declaring host-clock health or a reconciled verdict.
	if (command === "snapshot") {
		const r = openAutonomousStore(file, { readOnly: true });
		try {
			const {
				head: { seq, state: s },
				confirmed,
			} = r.projection();
			requireProof(
				s.simulated && s.hash === digest(simulationPlan(s.mode)),
				"INVALID_JOURNAL",
			);
			return {
				clock: "INJECTED",
				seq,
				lastRowAcknowledged: confirmed,
				phase: s.status,
				code: s.code,
				revision: s.revision,
				segment: s.segment,
				lastAt: s.lastAt,
				dueAt: s.dueAt,
				watchUntil: s.watchUntil,
				inFlight: s.inFlight.length,
				open: Object.values(s.positions).filter(Boolean).length,
				summary: s.summary,
			};
		} finally {
			r.close();
		}
	}
	if (command !== "report") {
		let mode = command === "simulate-continuous" ? "CONTINUOUS" : "DAY";
		if (command === "resume") {
			const r = openAutonomousStore(file, { readOnly: true });
			try {
				mode = r.head().state.mode;
			} finally {
				r.close();
			}
		}
		await simulateAutonomous(file, {
			mode,
			resume: command === "resume",
			signal,
		});
	}
	return reportAutonomous(file);
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	const controller = new AbortController();
	for (const name of ["SIGTERM", "SIGINT"])
		process.once(name, () => controller.abort());
	try {
		console.log(
			JSON.stringify(
				await runPaperStopAutonomous(process.argv.slice(2), controller.signal),
				null,
				2,
			),
		);
		if (process.argv[2] === "prepare") process.exitCode = 2;
	} catch (error) {
		const failure = fault(error.message);
		console.error(
			error.message === "INVALID_COMMAND"
				? "INVALID_COMMAND"
				: (failure.code ?? failure.type),
		);
		process.exitCode = 1;
	}
}
