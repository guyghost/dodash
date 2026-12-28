import { inspectPaperStopAutonomous } from "@dodash/models";
import { boundedRelease } from "./control-limit.mjs";

const limit = 120000;
const check = (ok, code = "UNCERTAIN") => {
	if (!ok) throw Error(code);
};
// One row per private object. An alarm is only a wake-up hint: the durable
// ordinal, parent and owner fence the work. RUNNING is never replayable.
function ledger(storage) {
	const { sql } = storage;
	sql.exec(
		`CREATE TABLE IF NOT EXISTS release_slice(singleton INTEGER PRIMARY KEY CHECK(singleton=1),id INTEGER NOT NULL,phase TEXT NOT NULL,at INTEGER NOT NULL,owner TEXT NOT NULL,root TEXT NOT NULL) STRICT`,
	);
	sql.exec(
		`CREATE TABLE IF NOT EXISTS release_veto(singleton INTEGER PRIMARY KEY CHECK(singleton=1),code TEXT NOT NULL,at INTEGER NOT NULL) STRICT`,
	);
	const row = () =>
		sql.exec("SELECT id,phase,at,owner,root FROM release_slice").toArray()[0];
	const stopped = () =>
		sql.exec("SELECT code FROM release_veto").toArray()[0]?.code;
	function save(before, id, phase, at, head) {
		const owner = head.state.owner ?? "",
			root = head.root;
		const args = [id, phase, at, owner, root];
		const result = before
			? sql.exec(
					"UPDATE release_slice SET id=?,phase=?,at=?,owner=?,root=? WHERE singleton=1 AND id=? AND phase=? AND at=? AND owner=? AND root=?",
					...args,
					before.id,
					before.phase,
					before.at,
					before.owner,
					before.root,
				)
			: sql.exec("INSERT INTO release_slice VALUES(1,?,?,?,?,?)", ...args);
		check(result.rowsWritten === 1);
		return { id, phase, at, owner, root };
	}
	function veto(code, at) {
		sql.exec("INSERT OR IGNORE INTO release_veto VALUES(1,?,?)", code, at);
		check(stopped());
		return stopped();
	}
	return { row, stopped, save, veto };
}

// The signed writer shares the control ledger, including a veto that may
// precede economic genesis. No alarm or calculation is started by this port.
export function signedJournalFence(storage) {
	const db = ledger(storage);
	function active() {
		check(!db.stopped(), "STOP");
	}
	function waiting(head, expected) {
		active();
		const row = db.row();
		check(
			row?.phase === "WAITING" &&
				Number.isSafeInteger(row.id) &&
				row.id > 0 &&
				Number.isSafeInteger(row.at) &&
				row.at > 0 &&
				row.at <= head.state.dueAt &&
				row.owner === head.owner &&
				row.root === head.root,
		);
		if (expected) check(row.id === expected.id && row.at === expected.at);
		return row;
	}
	function fresh() {
		active();
		check(!db.row(), "CONFLICT");
	}
	function rebase(before, next, expected) {
		active();
		const recovery = next.state.code === "RECOVERED";
		if (!recovery) {
			check(next.state.code === "WATCH");
			const row = db.row();
			if (!row) return;
			if (row.phase === "RUNNING") {
				check(row.owner === before.owner && next.state.lastAt < row.at);
				return;
			}
		}
		const row = waiting(before, expected);
		return db.save(row, row.id, row.phase, row.at, next);
	}
	return { active, fresh, waiting, rebase, veto: db.veto };
}

// Called inside the same transaction as a verified economic RECOVER. A
// RUNNING slice, a veto, or a stale parent can never be inherited or retried.
export function transferWaitingSlice(storage, previous, next) {
	const db = ledger(storage);
	check(!db.stopped());
	const row = db.row();
	if (!row) return;
	check(
		row.phase === "WAITING" &&
			row.owner === previous.owner &&
			row.root === previous.root &&
			next.state.code === "RECOVERED",
	);
	db.save(row, row.id, row.phase, row.at, next);
}

export function createReleaseControl({
	storage,
	read,
	veto,
	cancel,
	destroy,
	now,
}) {
	let db,
		closing,
		revoked = false;
	const journal = () => (db ??= ledger(storage));
	const owner = new AbortController();
	async function clear() {
		await storage.deleteAlarm();
		await storage.sync();
		check((await storage.getAlarm()) === null);
	}
	async function shutdown(code) {
		revoked = true;
		// Persist the veto independently of the calculation and before awaiting
		// cancellation, lease revocation, destruction or alarm deletion.
		let durable = false;
		try {
			code = storage.transactionSync(() => journal().veto(code, now()));
			durable = true;
		} catch {
			/* Storage failure must never prevent revocation and destruction. */
		}
		owner.abort();
		const results = await Promise.allSettled([
			boundedRelease(4000, async () => {
				await storage.sync();
				check(journal().stopped() === code);
			}),
			boundedRelease(4000, () => veto(code, now())),
			boundedRelease(4000, () => cancel(code)),
			boundedRelease(10000, () => destroy()),
			boundedRelease(4000, clear),
		]);
		check(
			durable &&
				results.every((r) => r.status === "fulfilled" && r.value !== false),
		);
		return "STOPPED";
	}
	function stop(code = "STOP") {
		const reason = [
			"STOP",
			"WATCH_LOST",
			"UNCERTAIN",
			"RATE_LIMIT",
			"INCOMPLETE",
			"BUDGET",
		].includes(code)
			? code
			: "UNCERTAIN";
		if (!closing) {
			const done = Promise.withResolvers();
			closing = done.promise;
			shutdown(reason).then(done.resolve, done.reject);
		}
		return closing;
	}
	function guard() {
		check(!revoked && !journal().stopped(), "STOP");
		const { head, confirmed } = read();
		check(
			confirmed === true &&
				Number.isSafeInteger(head.seq) &&
				head.seq > 0 &&
				head.root !== "0".repeat(64) &&
				typeof head.root === "string" &&
				/^[a-f0-9]{64}$/.test(head.root),
		);
		const at = now();
		const verdict = inspectPaperStopAutonomous(head.state, at);
		check(
			["WAITING", "HEALTHY"].includes(verdict),
			at >= head.state.watchUntil ? "WATCH_LOST" : "UNCERTAIN",
		);
		return head;
	}
	function safe(head) {
		const s = head.state;
		check(
			["waiting", "watching"].includes(s.status) &&
				s.inFlight.length === 0 &&
				s.token === null &&
				s.computingAt === null &&
				s.candidateHash === null,
		);
	}
	function current(expected) {
		const row = journal().row();
		check(row && Object.keys(expected).every((k) => row[k] === expected[k]));
	}
	async function arm(at, signal) {
		signal.throwIfAborted();
		await storage.setAlarm(at);
		if (signal.aborted || revoked || journal().stopped()) {
			await clear();
			throw Error("STOP");
		}
		await storage.sync();
		check((await storage.getAlarm()) === at);
		signal.throwIfAborted();
	}
	async function execute(claim, work, signal) {
		const { id, owner, at: deadline } = claim;
		function fence() {
			signal.throwIfAborted();
			current(claim);
			const head = guard();
			check(head.state.owner === owner && now() < deadline);
			return head;
		}
		// Persist and reread the watchdog before invoking even one calculation.
		await arm(deadline, signal);
		check(fence().root === claim.root);
		const at = await work(
			Object.freeze({ id, deadline, signal, guard: fence }),
		);
		signal.throwIfAborted();
		current(claim);
		const projection = read();
		if (
			at === null &&
			projection.confirmed &&
			inspectPaperStopAutonomous(projection.head.state, now()) === "COMPLETE"
		) {
			const closed = await Promise.all([cancel(), destroy(), clear()]);
			signal.throwIfAborted();
			check(closed.every((r) => r !== false));
			const completed = storage.transactionSync(() => {
				check(
					!journal().stopped() &&
						now() < deadline &&
						read().head.root === projection.head.root,
				);
				return journal().save(claim, id, "COMPLETE", now(), projection.head);
			});
			await storage.sync();
			current(completed);
			check(!journal().stopped() && now() < deadline);
			return "COMPLETE";
		}
		const head = fence();
		safe(head);
		check(
			Number.isSafeInteger(at) &&
				at > now() &&
				at <= head.state.dueAt &&
				at < head.state.watchUntil &&
				at < head.state.leaseUntil,
		);
		// The old owner remains fenced RUNNING until the next alarm has been
		// synced and read back. A crash in this gap is uncertainty, not a retry.
		await arm(at, signal);
		const queued = storage.transactionSync(() => {
			check(fence().root === head.root && now() < at);
			return journal().save(claim, id + 1, "WAITING", at, head);
		});
		await storage.sync();
		signal.throwIfAborted();
		current(queued);
		check(guard().root === head.root && now() < deadline && now() < at);
		return "SCHEDULED";
	}
	async function slice(id, work) {
		try {
			if (revoked || journal().stopped()) return "STOPPED";
			if (!Number.isSafeInteger(id) || id < 1) return "DUPLICATE";
			const claim = storage.transactionSync(() => {
				const row = journal().row();
				if (row ? row.id !== id : id !== 1) return null;
				if (row?.phase === "COMPLETE") return null;
				if (row?.phase === "RUNNING") {
					if (now() >= row.at) throw Error("UNCERTAIN");
					return null;
				}
				if (row) {
					check(row.phase === "WAITING");
					if (now() < row.at) return null;
				}
				const head = guard();
				safe(head);
				if (row)
					check(row.owner === head.state.owner && row.root === head.root);
				const until = Math.min(
					now() + limit,
					head.state.watchUntil,
					head.state.leaseUntil,
				);
				return journal().save(row, id, "RUNNING", until, head);
			});
			if (!claim) return "DUPLICATE";
			return await boundedRelease(
				claim.at - now(),
				(signal) => execute(claim, work, signal),
				owner.signal,
			);
		} catch (error) {
			if (revoked) return closing;
			let reason = error?.message ?? "UNCERTAIN";
			try {
				if (now() >= read().head.state.watchUntil) reason = "WATCH_LOST";
			} catch {
				reason = "UNCERTAIN";
			}
			return stop(reason);
		}
	}
	async function alarm(work) {
		try {
			if (revoked || journal().stopped()) return "STOPPED";
			const row = journal().row();
			if (!row) return "DUPLICATE";
			if (row.phase === "WAITING" && now() < row.at) {
				// A spurious delivery can consume the pending alarm. Restore only if the
				// same handoff is still current, never overwrite a later watchdog.
				await boundedRelease(
					4000,
					async (signal) => {
						if ((await storage.getAlarm()) === row.at) return;
						signal.throwIfAborted();
						current(row);
						check(guard().root === row.root && now() < row.at);
						await arm(row.at, signal);
					},
					owner.signal,
				);
				return "DUPLICATE";
			}
			return slice(row.id, work);
		} catch {
			return stop("UNCERTAIN");
		}
	}
	return Object.freeze({ guard, stop, slice, alarm });
}
