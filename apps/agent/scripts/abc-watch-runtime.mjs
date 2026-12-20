import { DatabaseSync } from "node:sqlite";
import { createPaperAbcWatch } from "@dodash/models";
import { createWatchJournal, readWatchEvidence } from "./abc-watch-storage.mjs";

// Local test supervisor only. No command, wallet, market client or writable
// economic connection is passed to the observer. The caller owns the alert DB.
export async function startPaperAbcWatch({
	expectedRun = null,
	paperPath,
	alerts,
	now = Date.now,
}) {
	let log;
	function journal() {
		log ??= createWatchJournal(alerts, expectedRun.runId);
		return log;
	}
	const watch = createPaperAbcWatch({
		expectedRun,
		now,
		journal: {
			load: () => journal().load(),
			save: (previous, next) => journal().save(previous, next),
		},
		read() {
			const db = new DatabaseSync(paperPath, {
				readOnly: true,
				allowExtension: false,
			});
			try {
				db.exec(
					"PRAGMA busy_timeout=1000; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON",
				);
				return readWatchEvidence(db);
			} finally {
				db.close();
			}
		},
	});
	let timer;
	function stop() {
		clearInterval(timer);
		timer = undefined;
	}
	const terminal = (state) =>
		["idle", "failed", "ended", "halted"].includes(state);
	async function check() {
		const result = await watch.send("TICK");
		if (terminal(result.state)) stop();
		return result;
	}
	const enabled = await watch.send("ENABLE");
	if (!terminal(enabled.state)) {
		const first = await check();
		if (!terminal(first.state)) timer = setInterval(check, 60_000);
	}
	return { stop, snapshot: watch.snapshot, events: () => log?.events() ?? [] };
}
