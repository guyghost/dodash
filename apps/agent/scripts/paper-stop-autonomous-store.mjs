import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import { resolvePaperStopAutonomous } from "@dodash/models";
import {
	check,
	confirm,
	decode,
	digest,
	encode,
	initialTip,
	terminal,
	transition,
} from "./paper-stop-autonomous-store-proof.mjs";

export { validateAutonomousSnapshot } from "./paper-stop-autonomous-store-proof.mjs";

// The control row alone is mutable. ACK is deliberately a separate commit:
// presence of a durable economic row does not establish receipt of its ACK.
const schema = [
	`CREATE TABLE autonomous_ack(seq INTEGER PRIMARY KEY REFERENCES autonomous_log(seq),root TEXT NOT NULL,time INTEGER NOT NULL,seal TEXT NOT NULL) STRICT`,
	`CREATE TABLE autonomous_attempt(run TEXT NOT NULL,family TEXT NOT NULL,product TEXT NOT NULL,slot INTEGER NOT NULL,generation INTEGER NOT NULL,seq INTEGER NOT NULL REFERENCES autonomous_log(seq),PRIMARY KEY(run,family,product,slot)) STRICT`,
	`CREATE TABLE autonomous_head(id INTEGER PRIMARY KEY CHECK(id=1),seq INTEGER NOT NULL,root TEXT NOT NULL,owner TEXT NOT NULL,state TEXT NOT NULL,ackSeq INTEGER NOT NULL,ackRoot TEXT NOT NULL,time INTEGER NOT NULL) STRICT`,
	`CREATE TABLE autonomous_log(seq INTEGER PRIMARY KEY CHECK(seq>0),root TEXT NOT NULL,event TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL) STRICT`,
	`CREATE TABLE autonomous_owner(owner TEXT PRIMARY KEY,seq INTEGER NOT NULL REFERENCES autonomous_log(seq)) STRICT`,
	`CREATE TABLE autonomous_sale(run TEXT NOT NULL,product TEXT NOT NULL,enteredAt INTEGER NOT NULL,seq INTEGER NOT NULL REFERENCES autonomous_log(seq),hash TEXT NOT NULL,PRIMARY KEY(run,product,enteredAt)) STRICT`,
];
const ledgers = {
	attempts: ["autonomous_attempt", "run family product slot generation seq"],
	owners: ["autonomous_owner", "owner seq"],
	sales: ["autonomous_sale", "run product enteredAt seq hash"],
};
function transaction(db, write, fn) {
	db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
	try {
		const result = fn();
		db.exec("COMMIT");
		return result;
	} catch (e) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw e;
	}
}
function identity(path) {
	const info = lstatSync(path, { bigint: true });
	check(info.isFile() && info.nlink === 1n && (info.mode & 0o777n) === 0o600n);
	return info;
}
function connect(path, create, readOnly) {
	for (const suffix of ["-wal", "-shm", ...(create ? ["-journal"] : [])])
		check(!lstatSync(path + suffix, { throwIfNoEntry: false }));
	if (create) closeSync(openSync(path, "wx", 0o600));
	const original = identity(path);
	if (!create) {
		const fd = openSync(path, "r");
		try {
			const b = Buffer.alloc(2);
			check(readSync(fd, b, 0, 2, 18) === 2 && b[0] === 1 && b[1] === 1);
		} finally {
			closeSync(fd);
		}
	}
	const db = new DatabaseSync(path, { readOnly, allowExtension: false });
	return { db, original };
}
function values({ head, ackSeq, ackRoot, time }) {
	return [
		head.seq,
		head.root,
		head.owner,
		JSON.stringify(head.state),
		ackSeq,
		ackRoot,
		time,
	];
}
function decodeRow(r) {
	check(r && !r.truncated);
	return {
		seq: r.seq,
		root: r.root,
		event: decode(r.event),
		state: decode(r.state),
		payload: decode(r.payload),
	};
}
const selectRow = `SELECT *,instr(root,char(0)) OR instr(event,char(0)) OR instr(state,char(0)) OR instr(payload,char(0)) AS truncated FROM autonomous_log`;
function schemaCheck(db) {
	const tables = db
		.prepare(
			"SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
		)
		.all();
	check(
		same(
			tables.map((t) => t.sql),
			schema,
		),
	);
}
function statements(db) {
	const head = db.prepare(
		"SELECT *,instr(root,char(0)) OR instr(owner,char(0)) OR instr(state,char(0)) OR instr(ackRoot,char(0)) AS truncated FROM autonomous_head WHERE id=1",
	);
	const row = db.prepare(`${selectRow} WHERE seq=?`);
	const previous = db.prepare("SELECT root FROM autonomous_log WHERE seq=?");
	const ack = db.prepare(
		"SELECT *,instr(root,char(0)) OR instr(seal,char(0)) AS truncated FROM autonomous_ack WHERE seq=?",
	);
	const end = db.prepare(
		"SELECT max(seq) AS seq,(SELECT max(seq) FROM autonomous_ack) AS ackSeq FROM autonomous_log",
	);
	const version = db.prepare("PRAGMA data_version");
	const empty = initialTip();
	// Constant-size projection for the independent watch and the hot path.
	function tip() {
		const raw = head.get();
		check(raw && !raw.truncated);
		const { seq, root, owner, ackSeq, ackRoot, time } = raw,
			state = decode(raw.state);
		const max = end.get();
		check((max.seq ?? 0) === seq && (max.ackSeq ?? 0) === ackSeq);
		const current = {
			head: { seq, root, owner, state },
			ackSeq,
			ackRoot,
			time,
		};
		if (!seq) {
			check(same(current, empty));
			return current;
		}
		const last = decodeRow(row.get(seq));
		const prior = seq === 1 ? empty.head.root : previous.get(seq - 1)?.root;
		check(
			prior &&
				last.root === root &&
				same(last.state, state) &&
				owner === (terminal(state) ? "" : state.owner),
		);
		check(root === digest([prior, seq, last.event, last.state, last.payload]));
		if (ackSeq) {
			const a = ack.get(ackSeq);
			check(
				a &&
					!a.truncated &&
					a.seal === ackRoot &&
					a.time === time &&
					a.root === previous.get(ackSeq)?.root &&
					a.seal ===
						digest([
							ackSeq === 1 ? empty.ackRoot : ack.get(ackSeq - 1)?.seal,
							ackSeq,
							a.root,
							a.time,
						]),
			);
		} else check(ackRoot === empty.ackRoot && time === 0);
		if (!terminal(state) && ackSeq === seq) check(time === state.lastAt);
		if (state.status === "ended")
			check(ackSeq === seq - 1 && last.payload?.ackRoot === ackRoot);
		return current;
	}
	const rows = db.prepare(`${selectRow} WHERE seq>? ORDER BY seq`);
	const matches = Object.fromEntries(
		Object.entries(ledgers).map(([k, [table, keys]]) => [
			k,
			db.prepare(
				`SELECT 1 FROM ${table} WHERE ${keys
					.split(" ")
					.map((key) => `${key}=?`)
					.join(" AND ")}`,
			),
		]),
	);
	const page = db.prepare(
		`${selectRow} WHERE seq>? AND seq<=? ORDER BY seq LIMIT 32`,
	);
	// A checkpoint verifier pins the two chain tips, not a long SQLite lock.
	// Fetch immutable rows in short reads, then verify outside the read lock.
	function* prefix(limit) {
		let cursor = 0;
		while (cursor < limit) {
			const batch = page.all(cursor, limit);
			check(batch.length);
			for (const row of batch) yield row;
			cursor = batch.at(-1).seq;
		}
	}
	function pin(size, integrity) {
		schemaCheck(db);
		if (integrity)
			check(db.prepare("PRAGMA quick_check").get().quick_check === "ok");
		check(
			BigInt(
				db.prepare("PRAGMA page_count").get().page_count *
					db.prepare("PRAGMA page_size").get().page_size,
			) === size,
		);
		const target = tip();
		check(
			db.prepare("SELECT count(*) n FROM autonomous_ack").get().n ===
				target.ackSeq,
		);
		const counts = Object.fromEntries(
			Object.entries(ledgers).map(([name, [table]]) => [
				name,
				db.prepare(`SELECT count(*) n FROM ${table}`).get().n,
			]),
		);
		return { target, counts };
	}
	function scan(collect, { target, counts }) {
		const data = [],
			acks = [];
		let current = initialTip();
		for (const r of prefix(target.head.seq)) {
			const entry = decodeRow(r);
			if (collect && entry.state.code === "RENEWED")
				check(
					entry.payload?.archiveHash ===
						digest({
							head: current.head,
							rows: data,
							acks,
							ackRoot: current.ackRoot,
						}),
				);
			const { tip: next, entries } = transition(
				current,
				entry.event,
				entry.state,
				entry.payload,
				true,
			);
			check(entry.seq === next.head.seq && entry.root === next.head.root);
			for (const [name, items] of Object.entries(entries))
				for (const item of items) {
					check(matches[name].get(...item));
					counts[name]--;
				}
			current = next;
			if (collect) data.push(entry);
			if (entry.seq <= target.ackSeq) {
				const a = ack.get(entry.seq);
				check(a && !a.truncated);
				const receipt = { seq: a.seq, root: a.root, time: a.time };
				current = confirm(current, receipt);
				check(current.ackRoot === a.seal);
				if (collect) acks.push(receipt);
			}
		}
		check(Object.values(counts).every((n) => n === 0));
		check(same(current, target));
		return {
			current,
			snapshot: {
				head: current.head,
				rows: data,
				acks,
				ackRoot: current.ackRoot,
			},
		};
	}
	function since(seq) {
		const target = tip();
		check(Number.isSafeInteger(seq) && seq >= 0 && seq <= target.head.seq);
		let root = seq ? previous.get(seq)?.root : empty.head.root;
		check(root);
		const out = [];
		for (const r of rows.iterate(seq)) {
			const entry = decodeRow(r);
			check(
				entry.seq === ++seq &&
					entry.root ===
						digest([root, seq, entry.event, entry.state, entry.payload]),
			);
			root = entry.root;
			out.push(entry);
		}
		check(seq === target.head.seq && root === target.head.root);
		return out;
	}
	return { tip, pin, scan, since, version: () => version.get().data_version };
}

function writer(db) {
	const cas = db.prepare(
		`UPDATE autonomous_head SET seq=?,root=?,owner=?,state=?,ackSeq=?,ackRoot=?,time=? WHERE id=1 AND seq=? AND root=? AND owner=? AND state=? AND ackSeq=? AND ackRoot=? AND time=?`,
	);
	const log = db.prepare("INSERT INTO autonomous_log VALUES(?,?,?,?,?)");
	const ack = db.prepare("INSERT INTO autonomous_ack VALUES(?,?,?,?)");
	const add = Object.fromEntries(
		Object.entries(ledgers).map(([name, [table, keys]]) => [
			name,
			db.prepare(
				`INSERT INTO ${table} VALUES(${keys
					.split(" ")
					.map(() => "?")
					.join(",")})`,
			),
		]),
	);
	function save(before, next) {
		check(
			cas.run(...values(next), ...values(before)).changes === 1,
			"CONFLICT",
		);
		return next;
	}
	return {
		append(before, event, state, payload, grouped = false) {
			const raw = encode(event),
				data = encode(payload),
				result = encode(state);
			const { tip, entries } = transition(
				before,
				event,
				state,
				payload,
				grouped,
			);
			log.run(tip.head.seq, tip.head.root, raw, result, data);
			for (const [name, items] of Object.entries(entries))
				for (const item of items) add[name].run(...item);
			return save(before, tip);
		},
		ack(before, seq, time, heads = [before.head]) {
			check(before.head.seq === seq);
			let next = before;
			for (const head of heads) {
				next = confirm(
					{ ...next, head },
					{ seq: head.seq, time, root: head.root },
				);
				ack.run(head.seq, head.root, time, next.ackRoot);
			}
			return save(before, next);
		},
	};
}
function initialize(file, { create, readOnly }) {
	check(
		typeof file === "string" &&
			file.length > 0 &&
			typeof create === "boolean" &&
			typeof readOnly === "boolean" &&
			!(create && readOnly),
	);
	const path = resolve(file);
	const { db, original } = connect(path, create, readOnly);
	try {
		db.exec(
			`PRAGMA busy_timeout=5000;PRAGMA trusted_schema=OFF;PRAGMA foreign_keys=ON;${readOnly ? "PRAGMA query_only=ON" : "PRAGMA synchronous=FULL"}`,
		);
		transaction(db, create, () => {
			if (create) {
				db.exec(schema.join(";"));
				db.prepare("INSERT INTO autonomous_head VALUES(1,?,?,?,?,?,?,?)").run(
					...values(initialTip()),
				);
			}
			schemaCheck(db);
		});
		function current() {
			const info = identity(path);
			check(info.dev === original.dev && info.ino === original.ino);
			return info;
		}
		return {
			db,
			current,
			sql: statements(db),
			write: readOnly ? null : writer(db),
		};
	} catch {
		db.close();
		throw Error("INVALID_JOURNAL");
	}
}
const known = new Set([
	"CONFLICT",
	"STOP",
	"UNCERTAIN",
	"INVALID_JOURNAL",
	"RATE_LIMIT",
	"TERMINAL",
	"READ_ONLY",
	"CLOSED",
]);
function safe(fn) {
	try {
		return fn();
	} catch (e) {
		throw Error(known.has(e?.message) ? e.message : "INVALID_JOURNAL");
	}
}

/** A new writer must own the first SIMULATE. Opening an existing file never
 * grants authority to resume; only a verified RECOVER may change ownership. */
export function openAutonomousStore(
	file,
	{ owner, create = false, readOnly = false } = {},
) {
	return safe(() => {
		check(readOnly || (typeof owner === "string" && owner.length > 0));
		const { db, current, sql, write } = initialize(file, { create, readOnly });
		let closed = false,
			active = create,
			stable,
			stamp,
			expected;
		function run(writeAccess, fn) {
			return safe(() => {
				check(!closed, "CLOSED");
				check(!writeAccess || write, "READ_ONLY");
				return transaction(db, writeAccess, () => {
					sql.version();
					return fn(current());
				});
			});
		}
		function close() {
			if (!closed) {
				closed = true;
				db.close();
			}
		}
		try {
			// A resumable writer pins a fully replayed prefix before acquiring a lease.
			if (!readOnly)
				run(false, (info) => {
					expected = create
						? sql.tip()
						: sql.scan(true, sql.pin(info.size, true)).current;
					stamp = sql.version();
				});
		} catch (e) {
			close();
			throw e;
		}
		function checkOwner() {
			const actual = sql.tip();
			check(
				!terminal(actual.head.state),
				["STOP", "RATE_LIMIT"].includes(actual.head.state.code)
					? actual.head.state.code
					: "TERMINAL",
			);
			check(sql.version() === stamp && same(actual, expected), "CONFLICT");
			if (active && actual.head.seq)
				check(actual.head.owner === owner, "CONFLICT");
			return actual;
		}
		function commit(fn) {
			const next = run(true, () => fn(checkOwner()));
			// Commit, release the write lock, then read the persisted bytes back. A
			// concurrent STOP between the two transactions must win over the receipt.
			const actual = run(false, () => {
				const t = sql.tip();
				check(
					sql.version() === stamp && same(t, next),
					t.head.state.code === "STOP" ? "STOP" : "UNCERTAIN",
				);
				return t;
			});
			expected = actual;
			return structuredClone(actual.head);
		}
		function append(event, state, payload = null) {
			if (event?.type === "STOP") {
				const prior = run(false, () => sql.tip().head);
				if (terminal(prior.state)) return prior;
			}
			check(active && event?.type !== "RECOVER", "CONFLICT");
			if (event.type === "SIMULATE") check(event.owner === owner, "CONFLICT");
			return commit((prior) => {
				if (state?.code === "COMPLETE" || state?.code === "RENEWED") {
					check(
						stable?.root === prior.head.root &&
							stable.ackRoot === prior.ackRoot,
						"UNCERTAIN",
					);
					if (state.code === "RENEWED")
						check(stable.archiveHash === payload?.archiveHash);
				}
				return write.append(prior, event, state, payload);
			});
		}
		// Two simultaneous families reserve atomically. No dispatchable ACK is
		// visible until every member was read back after that transaction committed.
		function reserveGroup(batch, time) {
			check(active && Array.isArray(batch) && [1, 2].includes(batch.length));
			const [first] = batch;
			const heads = [];
			const last = commit((before) => {
				check(before.head.seq === before.ackSeq, "UNCERTAIN");
				let tip = before;
				for (const { event, state, payload = null } of batch) {
					check(
						event.now === first.event.now &&
							["RESERVE", "RESERVE_L2"].includes(event.type),
					);
					check(
						state.code ===
							(event.type === "RESERVE" ? "RESERVED" : "RESERVED_L2"),
					);
					tip = write.append(tip, event, state, payload, true);
					heads.push(tip.head);
				}
				return tip;
			});
			return commit((prior) => {
				const rows = sql.since(last.seq - heads.length);
				check(
					rows.length === heads.length &&
						rows.every(
							(row, i) =>
								row.root === heads[i].root && same(row.state, heads[i].state),
						),
				);
				return write.ack(prior, last.seq, time, heads);
			});
		}
		function recover(event, state, payload = null) {
			check(
				!active && event?.type === "RECOVER" && event.owner === owner,
				"CONFLICT",
			);
			const head = commit((prior) => {
				check(prior.head.owner !== owner, "CONFLICT");
				return write.append(prior, event, state, payload);
			});
			active = !terminal(head.state);
			return head;
		}
		function guard() {
			return run(false, () => {
				check(active, "CONFLICT");
				const tip = checkOwner();
				check(tip.head.seq > 0 && tip.head.seq === tip.ackSeq, "UNCERTAIN");
				return tip.head;
			});
		}
		function snapshot() {
			const pinned = run(false, (info) => sql.pin(info.size, false));
			const result = safe(() => sql.scan(true, pinned).snapshot);
			run(false, () => {
				const tip = sql.tip();
				check(tip.head.seq >= result.head.seq);
				if (tip.head.seq === result.head.seq)
					check(tip.head.root === result.head.root);
			});
			return result;
		}
		function doubleSnapshot() {
			const first = snapshot();
			// Re-scan from genesis without holding two copies of economic payloads.
			const pinned = run(false, (info) => sql.pin(info.size, true));
			const { current: second } = safe(() => sql.scan(false, pinned));
			run(false, () => check(same(sql.tip(), second), "CONFLICT"));
			check(
				same(first.head, second.head) &&
					first.acks.length === second.ackSeq &&
					first.ackRoot === second.ackRoot,
				"CONFLICT",
			);
			stable = {
				root: first.head.root,
				ackRoot: first.ackRoot,
				archiveHash:
					first.head.state.mode === "CONTINUOUS" &&
					first.head.state.status === "watching"
						? digest(first)
						: null,
			};
			return first;
		}
		return {
			head: () => run(false, () => sql.tip().head),
			projection: () =>
				run(false, () => {
					const t = sql.tip();
					return {
						head: t.head,
						confirmed: t.head.seq > 0 && t.ackSeq === t.head.seq,
					};
				}),
			confirmed: () =>
				run(false, () => {
					const t = sql.tip();
					return t.head.seq > 0 && t.ackSeq === t.head.seq;
				}),
			append,
			reserveGroup,
			recover,
			guard,
			ack(seq, time) {
				check(active, "CONFLICT");
				return commit((prior) => write.ack(prior, seq, time));
			},
			since: (seq) => run(false, () => sql.since(seq)),
			snapshot,
			doubleSnapshot,
			close,
		};
	});
}

/** An independent private command, not a way to acquire an economic lease. */
export function stopAutonomous(file, now) {
	return safe(() => {
		const { db, current, sql, write } = initialize(file, {
			create: false,
			readOnly: false,
		});
		try {
			const next = transaction(db, true, () => {
				current();
				const before = sql.tip();
				if (terminal(before.head.state)) return before;
				// A host command has no authority to advance a simulation clock.
				const event = {
					type: "STOP",
					now:
						now ??
						(before.head.state.simulated
							? Math.max(before.time, before.head.state.lastAt)
							: Date.now()),
				};
				const state = resolvePaperStopAutonomous(before.head.state, event);
				check(terminal(state));
				return write.append(before, event, state, null);
			});
			return transaction(db, false, () => {
				current();
				const actual = sql.tip();
				check(same(actual, next));
				return actual.head;
			});
		} finally {
			db.close();
		}
	});
}
