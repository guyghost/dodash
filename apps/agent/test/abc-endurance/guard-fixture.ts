import { createSqliteStorage } from "../sqlite-storage.js";
import type { EnduranceStorage } from "./guard.js";

/** Local SQLite only. Deterministic synthetic counters are never provider measurements. */
export function createEnduranceStorage() {
	const { db, storage: sqlite } = createSqliteStorage();
	const telemetry = { rowsRead: 0, rowsWritten: 0, databaseSize: 4096 };
	const changes = db.prepare("SELECT total_changes() AS n");
	const storage: EnduranceStorage = {
		transactionSync: sqlite.transactionSync,
		sql: {
			get databaseSize() {
				return telemetry.databaseSize;
			},
			exec(statement, ...bindings) {
				const before = Number(changes.get()!.n);
				const rows = sqlite.sql.exec(statement, ...bindings).toArray();
				const rowsWritten = Number(changes.get()!.n) - before;
				telemetry.rowsWritten += rowsWritten;
				telemetry.rowsRead += rows.length;
				return { toArray: () => rows, rowsRead: rows.length, rowsWritten };
			},
		},
	};
	return { db, storage, telemetry };
}
