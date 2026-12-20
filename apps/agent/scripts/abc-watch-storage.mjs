import { isDeepStrictEqual } from "node:util";
import { ABC_CONTINUOUS } from "@dodash/models";

const manifest = JSON.stringify(ABC_CONTINUOUS);
const arms = ["A", "B", "C"];
const natural = (n) => Number.isSafeInteger(n) && n >= 0;
const revision = (n) => natural(n) && n <= ABC_CONTINUOUS.count;

// Un seul instantané SQL. Ne jamais ouvrir AbcJournal ici : son constructeur
// initialise le schéma et son lecteur désérialise les livres économiques.
export function readWatchEvidence(db) {
	const statement = db.prepare(`SELECT c.manifest, c.cursor, c.state, c.stopped,
		b.arm, b.revision, last.revision AS batchRevision, last.close_ms AS lastClose
		FROM abc_control c CROSS JOIN abc_books b
		LEFT JOIN (SELECT revision, close_ms FROM abc_batches ORDER BY revision DESC LIMIT 1) last ON 1
		WHERE c.id=1 ORDER BY b.arm LIMIT 4`);
	let rows;
	try {
		rows = statement.all();
	} catch (error) {
		// node:sqlite refuse de convertir un entier SQLite hors plage sûre.
		if (error?.code === "ERR_OUT_OF_RANGE") return null;
		throw error;
	}
	if (rows.length !== arms.length) return null;
	const { cursor, state, stopped, batchRevision, lastClose } = rows[0];
	if (
		rows[0].manifest !== manifest ||
		!revision(cursor) ||
		!["waiting", "failed", "halted", "ended"].includes(state) ||
		stopped !== Number(state === "failed" || state === "halted") ||
		(state === "ended") !== (cursor === ABC_CONTINUOUS.count) ||
		batchRevision !== (cursor === 0 ? null : cursor) ||
		lastClose !==
			(cursor === 0
				? null
				: ABC_CONTINUOUS.startAt + cursor * ABC_CONTINUOUS.intervalMs) ||
		!rows.every((r, i) => r.arm === arms[i] && revision(r.revision))
	)
		return null;
	// Une révision désynchronisée mais représentable doit atteindre le résolveur.
	return {
		runId: ABC_CONTINUOUS.runId,
		version: ABC_CONTINUOUS.version,
		control: { cursor, state, stopped: stopped === 1 },
		revisions: Object.fromEntries(
			rows.map(({ arm, revision }) => [arm, revision]),
		),
		lastClose,
	};
}

const states = new Set([
	"idle",
	"waiting",
	"healthy",
	"warning",
	"critical",
	"halted",
	"failed",
	"ended",
]);
const effects = new Set([
	"NONE",
	"INCIDENT_OPENED",
	"ESCALATED",
	"REPLACED",
	"RESOLVED",
]);
const causes = new Set([
	"LATE",
	"LAG_LIMIT",
	"UNAVAILABLE",
	"UNSYNCHRONIZED",
	"STOPPED",
	"ENGINE_FAILED",
	"INVALID_EVIDENCE",
]);
const codes = new Set([
	...causes,
	"DISABLED",
	"INVALID_CONFIG",
	"WAITING",
	"ON_TIME",
	"COMPLETE",
	"WRITE_FAILED",
]);

// Validation du format persistant uniquement. Le modèle décide des transitions.
function checkpoint(value) {
	const issue = value?.incident;
	if (
		!states.has(value?.state) ||
		!codes.has(value.code) ||
		!effects.has(value.effect) ||
		!natural(value.now) ||
		!revision(value.cursor) ||
		!natural(value.sequence) ||
		(issue !== null &&
			(typeof issue?.id !== "string" ||
				!issue.id ||
				!causes.has(issue.code) ||
				issue.family !==
					(["LATE", "LAG_LIMIT"].includes(issue.code) ? "DELAY" : issue.code) ||
				!natural(issue.openedAt) ||
				!revision(issue.cursor)))
	)
		throw Error("INVALID_CHECKPOINT");
	return value;
}

export function createWatchJournal(db, runId) {
	if (
		typeof runId !== "string" ||
		!runId.trim() ||
		db
			.prepare(
				"SELECT 1 FROM sqlite_master WHERE name COLLATE NOCASE IN ('abc_control','abc_books','abc_batches','abc_operations','activation_once','activation_control','activation_books','activation_batches','activation_operations','experiment_once','experiment_control','experiment_books','experiment_batches','experiment_operations') LIMIT 1",
			)
			.get()
	)
		throw Error("INVALID_JOURNAL");
	db.exec(`CREATE TABLE IF NOT EXISTS abc_watch_state (
		run_id TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS abc_watch_events (
		id INTEGER PRIMARY KEY, run_id TEXT NOT NULL, snapshot TEXT NOT NULL);
		CREATE INDEX IF NOT EXISTS abc_watch_run ON abc_watch_events(run_id,id)`);
	const current = db.prepare(`SELECT
		(SELECT snapshot FROM abc_watch_state WHERE run_id=?) AS snapshot,
		EXISTS(SELECT 1 FROM abc_watch_events WHERE run_id=?) AS history`);
	const put =
		db.prepare(`INSERT INTO abc_watch_state(run_id,snapshot) VALUES (?,?)
		ON CONFLICT(run_id) DO UPDATE SET snapshot=excluded.snapshot`);
	const append = db.prepare(
		"INSERT INTO abc_watch_events(run_id,snapshot) VALUES (?,?)",
	);
	const prune =
		db.prepare(`DELETE FROM abc_watch_events WHERE run_id=? AND id <= (
		SELECT id FROM abc_watch_events WHERE run_id=? ORDER BY id DESC LIMIT 1 OFFSET 100)`);
	const list = db.prepare(
		"SELECT snapshot FROM abc_watch_events WHERE run_id=? ORDER BY id",
	);
	function load() {
		const { snapshot, history } = current.get(runId, runId);
		if (snapshot === null) {
			if (history) throw Error("INVALID_CHECKPOINT");
			return null;
		}
		return checkpoint(JSON.parse(snapshot));
	}
	function save(previous, next) {
		checkpoint(previous);
		const text = JSON.stringify(checkpoint(next));
		db.exec("BEGIN IMMEDIATE");
		try {
			const stored = load();
			if (
				stored === null
					? !(
							["idle", "waiting"].includes(previous.state) &&
							previous.sequence === 0 &&
							previous.cursor === 0 &&
							previous.incident === null &&
							previous.effect === "NONE"
						)
					: !isDeepStrictEqual(stored, previous)
			)
				throw Error("STALE_CHECKPOINT");
			put.run(runId, text);
			if (next.effect !== "NONE") {
				append.run(runId, text);
				prune.run(runId, runId);
			}
			db.exec("COMMIT");
		} catch (error) {
			if (db.isTransaction) db.exec("ROLLBACK");
			throw error;
		}
	}
	function events() {
		return list
			.all(runId)
			.map(({ snapshot }) => checkpoint(JSON.parse(snapshot)));
	}
	return { load, save, events };
}
