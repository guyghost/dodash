import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { onTestFinished } from "vitest";
import type { SqlExecutor } from "../src/paper-order-store.js";

/** Only the Durable Object storage boundary is substituted. SQLite runs the real SQL. */
export const createSqliteStorage = () => {
	const db = new DatabaseSync(":memory:");
	onTestFinished(() => db.close());
	const sql: SqlExecutor = <T>(
		parts: TemplateStringsArray,
		...values: (string | number | boolean | null)[]
	) =>
		db.prepare(parts.join("?")).all(
			...values.map((value) => typeof value === "boolean" ? Number(value) : value),
		) as T[];
	const exec = (statement: string, ...values: SQLInputValue[]) => {
		const rows = db.prepare(statement).all(...values);
		return { toArray: () => rows };
	};
	const transactionSync = <T>(operation: () => T): T => {
		db.exec("BEGIN");
		try {
			const result = operation();
			db.exec("COMMIT");
			return result;
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
	};
	return { db, sql, storage: { sql: { exec }, transactionSync } };
};
