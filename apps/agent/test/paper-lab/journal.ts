import {
	type PaperAbcBatch,
	type PaperAbcPreflight,
	paperAbcStart,
	resolvePaperAbcBatch,
} from "@dodash/models";

export type Storage = {
	sql: {
		exec(
			statement: string,
			...values: (string | number)[]
		): { toArray(): Record<string, unknown>[] };
	};
	transactionSync<T>(operation: () => T): T;
};

// Append-only. Each accepted row contains the three complete books, decisions,
// operations and common cursor. The operation index prevents cross-batch reuse.
export function openJournal(db: Storage, preflight: PaperAbcPreflight) {
	const { runId } = preflight;
	const sql = (statement: string, ...args: (number | string)[]) =>
		db.sql.exec(statement, ...args).toArray();
	sql(
		"CREATE TABLE IF NOT EXISTS batches (run TEXT NOT NULL, at_ms INTEGER NOT NULL, batch TEXT NOT NULL, cursor TEXT NOT NULL, PRIMARY KEY(run,at_ms))",
	);
	sql(
		"CREATE TABLE IF NOT EXISTS operations (run TEXT NOT NULL, arm TEXT NOT NULL, product TEXT NOT NULL, id TEXT NOT NULL, at_ms INTEGER NOT NULL, PRIMARY KEY(run,arm,product,id))",
	);
	const encode = JSON.stringify;
	function read() {
		let cursor = paperAbcStart(preflight);
		if (!cursor) throw Error("PREFLIGHT");
		const rows = sql("SELECT * FROM batches WHERE run=? ORDER BY at_ms", runId);
		const index = new Set(
			sql("SELECT * FROM operations WHERE run=?", runId).map((r) =>
				encode([r.arm, r.product, r.id, r.at_ms]),
			),
		);
		for (const row of rows) {
			const batch: PaperAbcBatch = JSON.parse(String(row.batch));
			const decision = resolvePaperAbcBatch(batch);
			if (
				decision.type !== "COMMIT" ||
				row.at_ms !== decision.cursor.close ||
				encode(batch.previous) !== encode(cursor) ||
				row.cursor !== encode(decision.cursor)
			)
				throw Error("CONFLICT");
			for (const r of batch.receipts)
				for (const op of r.operations)
					if (
						!index.delete(
							encode([r.arm, op.productId, op.operationId, r.close]),
						)
					)
						throw Error("CONFLICT");
			cursor = decision.cursor;
		}
		if (index.size) throw Error("CONFLICT");
		return { cursor, rows };
	}
	function commit(batch: PaperAbcBatch) {
		const decision = resolvePaperAbcBatch(batch);
		if (decision.type !== "COMMIT") throw Error("NOT_READY");
		return db.transactionSync(() => {
			if (encode(read().cursor) !== encode(batch.previous))
				throw Error("STALE");
			sql(
				"INSERT INTO batches VALUES (?,?,?,?)",
				runId,
				decision.cursor.close,
				encode(batch),
				encode(decision.cursor),
			);
			for (const r of batch.receipts)
				for (const op of r.operations)
					sql(
						"INSERT INTO operations VALUES (?,?,?,?,?)",
						runId,
						r.arm,
						op.productId,
						op.operationId,
						r.close,
					);
			return decision.cursor;
		});
	}
	return { read, commit };
}
