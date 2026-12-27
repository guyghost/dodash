// Test adapter only. No imports from the Worker entry graph.
import { DatabaseSync } from "node:sqlite";
export function createJournalStorage(file = ":memory:") {
	const db = new DatabaseSync(file);
	let alarm = null;
	return {
		db,
		close: () => db.close(),
		sql: {
			exec(q, ...args) {
				const stmt = db.prepare(q);
				const rows = stmt.columns().length
					? stmt.all(...args).map((row) => ({ ...row }))
					: null;
				const rowsWritten = rows ? 0 : stmt.run(...args).changes;
				return { rowsWritten, toArray: () => rows ?? [] };
			},
		},
		transactionSync(fn) {
			db.exec("BEGIN IMMEDIATE");
			try {
				const result = fn();
				db.exec("COMMIT");
				return result;
			} catch (e) {
				db.exec("ROLLBACK");
				throw e;
			}
		},
		async sync() {},
		async getAlarm() {
			return alarm;
		},
		async setAlarm(t) {
			alarm = Number(t);
		},
		async deleteAlarm() {
			alarm = null;
		},
	};
}
