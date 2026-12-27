// Offline only. The operator supplies two independent downloads after rollback
// and the expected deployment identity; neither is inferred from the journal.
import { hash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { auditQualificationEconomy } from "./qualification-audit-economy.mjs";
import { replayQualificationArchive } from "./qualification-engine.mjs";
import { replayQualification } from "./qualification-journal.mjs";
import { check, limit } from "./wire.mjs";

const incomplete = () => {
	throw Error("UNVERIFIED");
};
function fingerprint(path) {
	const info = lstatSync(path, { bigint: true });
	check(info.isFile() && info.nlink === 1n && (info.mode & 0o777n) === 0o600n);
	check(
		["-wal", "-shm", "-journal"].every((suffix) => !existsSync(path + suffix)),
	);
	if (!info.size) incomplete();
	check(info.size <= 32 * limit);
	const bytes = readFileSync(path);
	check(bytes.length === Number(info.size));
	return {
		dev: info.dev,
		ino: info.ino,
		mtime: info.mtimeNs,
		ctime: info.ctimeNs,
		size: bytes.length,
		digest: hash("sha256", bytes, "hex"),
	};
}
function json(text, size, max) {
	check(
		typeof text === "string" && size <= max && size === Buffer.byteLength(text),
	);
	const value = JSON.parse(text);
	check(JSON.stringify(value) === text);
	return value;
}
function rows(db) {
	// Require stored columns, not a second version of the journal hidden in
	// extra fields, an expression, or a differently keyed table.
	const columns = db.prepare("PRAGMA table_xinfo(qualification)").all();
	check(
		same(
			columns.map(({ name, type, pk, hidden }) => [name, type, pk, hidden]),
			[
				["id", "INTEGER", 1, 0],
				["event", "TEXT", 0, 0],
				["payload", "TEXT", 0, 0],
				["root", "TEXT", 0, 0],
			],
		),
	);
	const data = db
		.prepare(
			`SELECT id,event,payload,root,length(CAST(event AS BLOB)) AS eventSize,length(CAST(payload AS BLOB)) AS payloadSize,length(CAST(root AS BLOB)) AS rootSize FROM qualification ORDER BY id LIMIT 23`,
		)
		.all();
	check(data.length <= 22 && data.every(({ id }, index) => id === index + 1));
	return data.map((r) => {
		check(r.rootSize === 64 && /^[a-f0-9]{64}$/.test(r.root));
		return {
			event: json(r.event, r.eventSize, 4096),
			payload: json(r.payload, r.payloadSize, limit),
			root: r.root,
		};
	});
}
function read(path, version, probeAt) {
	const db = new DatabaseSync(
		`${pathToFileURL(path).href}?immutable=1&mode=ro`,
		{ readOnly: true },
	);
	try {
		db.exec("PRAGMA query_only=ON;PRAGMA trusted_schema=OFF");
		check(db.prepare("PRAGMA quick_check(1)").get().quick_check === "ok");
		const schema = db
			.prepare(
				"SELECT name,type FROM sqlite_schema WHERE name IN ('qualification','_cf_METADATA') OR name GLOB 'qualification_*'",
			)
			.all();
		check(
			schema.every(
				(r) =>
					r.type === "table" &&
					["qualification", "_cf_METADATA"].includes(r.name),
			),
		);
		let cleared = false;
		if (schema.some((r) => r.name === "_cf_METADATA")) {
			// A missing key is not SQL NULL. A non-null alarm contradicts CLOSED.
			const alarms = db
				.prepare(
					"SELECT key,typeof(value) AS type FROM _cf_METADATA WHERE key=1 LIMIT 2",
				)
				.all();
			if (alarms.length) {
				check(
					alarms.length === 1 &&
						alarms[0].key === 1 &&
						alarms[0].type === "null",
				);
				cleared = true;
			}
		}
		if (!schema.some((r) => r.name === "qualification")) incomplete();
		const journal = replayQualification(rows(db));
		const { state } = journal;
		if (journal.rows.length) {
			check(state.version === version && state.probeAt === probeAt);
			check(state.phase !== "failed" && state.phase !== "halted");
		}
		return { ...journal, cleared };
	} finally {
		db.close();
	}
}

export async function auditQualification(input) {
	try {
		const { files, version, probeAt, supervisor } = input ?? {};
		// The independent Cron result follows the final sync and RPC. A stored
		// CLOSED row cannot stand in for the supervisor receiving confirmation.
		if (supervisor == null) incomplete();
		check(supervisor === "RECORDED");
		if (
			!Array.isArray(files) ||
			files.length !== 2 ||
			!files.every((f) => typeof f === "string" && f) ||
			!version ||
			!Number.isSafeInteger(probeAt)
		)
			incomplete();
		const [first, second] = files;
		const left = fingerprint(first),
			right = fingerprint(second);
		if (left.dev === right.dev && left.ino === right.ino) incomplete();
		const a = read(first, version, probeAt),
			b = read(second, version, probeAt);
		const common = Math.min(a.rows.length, b.rows.length);
		check(same(a.rows.slice(0, common), b.rows.slice(0, common)));
		if (!a.cleared || !b.cleared || common !== 22) incomplete();
		const { state, root, rows } = a;
		check(
			left.digest === right.digest && root === b.root && same(state, b.state),
		);
		check(
			state.phase === "ended" &&
				state.code === "RECORDED" &&
				state.pending === null &&
				state.sales === 1 &&
				state.checkpointRoot === rows[10].root &&
				state.stopRoot === rows[19].root,
		);
		const events = rows.map((row) => row.event);
		const archive = await replayQualificationArchive({ rows, state, root });
		const metrics = await auditQualificationEconomy(rows);
		check(
			metrics.bookHash === state.bookHash &&
				same(archive.book, rows[19].payload.result),
		);
		check(same(left, fingerprint(first)) && same(right, fingerprint(second)));
		return {
			verdict: "MATCH",
			rows: rows.length,
			sqliteBytes: left.size,
			sqliteSha256: left.digest,
			root,
			checkpointRoot: state.checkpointRoot,
			alarmCleared: a.cleared,
			sales: state.sales,
			...metrics,
			elapsedMs: state.at - probeAt,
			ackMs: events.flatMap((e, i) =>
				e.type === "ACK" ? [e.at - events[i - 1].at] : [],
			),
		};
	} catch (error) {
		const absent = [
			"ENOENT",
			"EACCES",
			"ENOTDIR",
			"UNVERIFIED",
			"EXPIRED",
			"UNCERTAIN",
		].includes(error?.code ?? error?.message);
		return { verdict: absent ? "UNVERIFIED" : "MISMATCH" };
	}
}
