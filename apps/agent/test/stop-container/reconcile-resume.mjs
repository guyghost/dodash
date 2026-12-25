import { existsSync } from "node:fs";
import { snapshotDigest } from "./reconcile-settlement.mjs";
import { advanceReconciliation } from "./reconcile-step.mjs";
import { openReconciliation } from "./reconcile-store.mjs";

// Internal child entrypoint: the database is the only handoff, never the parent's book.
const [path, id] = process.argv.slice(2);
if (process.argv.length !== 4 || !path || !existsSync(path))
	throw Error("INVALID_COMMAND");
const db = openReconciliation(path, id);
try {
	const rows = db.read();
	if (rows.length !== 1) throw Error("INVALID_SEQUENCE");
	const [prior] = rows;
	const snapshot = await advanceReconciliation(id, prior.snapshot);
	const { book } = JSON.parse(snapshot);
	const event = {
		type: "RESUME",
		id,
		parent: prior.event.settledHash,
		revision: book.revision,
		closeAt: book.closeAt,
		products: Object.keys(book.pockets),
		snapshotHash: snapshotDigest(snapshot),
	};
	if (db.append(event, snapshot) !== "APPLIED") throw Error("RESUME_FAILED");
} finally {
	db.close();
}
