import {
	check,
	decode,
	digest,
	encode,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";

// UTF-16 code units, not bytes. Never split a surrogate pair. At most 192 KiB
// of UTF-8 per call; no economic object is bound to an unbounded SQL value.
const width = 65536,
	maxParts = 64;
const schema = [
	`CREATE TABLE IF NOT EXISTS aj_budget(seq INTEGER PRIMARY KEY, body TEXT NOT NULL, stamp TEXT NOT NULL) STRICT`,
	`CREATE TABLE IF NOT EXISTS aj_head(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL, stamp TEXT NOT NULL) STRICT`,
	`CREATE TABLE IF NOT EXISTS aj_log(seq INTEGER PRIMARY KEY, parts INTEGER NOT NULL CHECK(parts BETWEEN 1 AND 64), root TEXT NOT NULL) STRICT`,
	`CREATE TABLE IF NOT EXISTS aj_chunk(seq INTEGER NOT NULL, part INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(seq,part)) STRICT`,
	`CREATE TABLE IF NOT EXISTS aj_ack(seq INTEGER PRIMARY KEY, root TEXT NOT NULL, time INTEGER NOT NULL, seal TEXT NOT NULL) STRICT`,
	`CREATE TABLE IF NOT EXISTS aj_unique(kind TEXT NOT NULL, key TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(kind,key)) STRICT`,
];
function split(raw) {
	check(raw.length <= width * maxParts);
	const parts = [];
	for (let offset = 0; offset < raw.length; ) {
		let end = Math.min(offset + width, raw.length);
		if (/[\uD800-\uDBFF]/.test(raw[end - 1])) end--;
		parts.push(raw.slice(offset, end));
		offset = end;
	}
	check(parts.length <= maxParts);
	return parts;
}
const text = (col) => `instr(${col},char(0)) AS truncated`;
export function journalSql(storage) {
	const { sql } = storage;
	for (const q of schema) sql.exec(q);
	function all(q, ...args) {
		const rows = sql.exec(q, ...args).toArray();
		for (const r of rows) check(!r.truncated);
		return rows;
	}
	const one = (q, ...args) => all(q, ...args)[0];
	function write(q, ...args) {
		check(sql.exec(q, ...args).rowsWritten > 0);
	}
	function insert(row) {
		const { seq, root } = row;
		const parts = split(encode(row));
		write("INSERT INTO aj_log VALUES(?,?,?)", seq, parts.length, root);
		for (const [part, body] of parts.entries())
			write("INSERT INTO aj_chunk VALUES(?,?,?)", seq, part, body);
	}
	function row(seq) {
		const meta = one(
			`SELECT parts,root,${text("root")} FROM aj_log WHERE seq=?`,
			seq,
		);
		check(meta && meta.parts > 0 && meta.parts <= maxParts);
		const parts = all(
			`SELECT part,body,${text("body")} FROM aj_chunk WHERE seq=? ORDER BY part LIMIT 65`,
			seq,
		);
		check(parts.length === meta.parts);
		let raw = "";
		for (const [i, p] of parts.entries()) {
			check(p.part === i && p.body.length > 0 && p.body.length <= width);
			raw += p.body;
		}
		const value = decode(raw),
			canonical = split(raw);
		check(
			value.seq === seq &&
				value.root === meta.root &&
				canonical.length === parts.length &&
				parts.every((p, i) => p.body === canonical[i]),
		);
		return value;
	}
	function ledger(entries, seq, insert) {
		let count = 0;
		for (const [kind, items] of Object.entries(entries))
			for (const item of items) {
				const size = kind === "attempts" ? 4 : kind === "sales" ? 3 : 1;
				const key = encode(item.slice(0, size)),
					body = encode(item);
				if (insert)
					write("INSERT INTO aj_unique VALUES(?,?,?,?)", kind, key, seq, body);
				const saved = one(
					`SELECT seq,body,${text("body")} FROM aj_unique WHERE kind=? AND key=?`,
					kind,
					key,
				);
				check(saved?.seq === seq && saved.body === body);
				count++;
			}
		return count;
	}
	function read() {
		const h = one(
			`SELECT body,stamp,instr(body,char(0)) OR instr(stamp,char(0)) AS truncated FROM aj_head WHERE id=1`,
		);
		if (!h) {
			check(one("SELECT max(seq) AS seq FROM aj_log").seq === null);
			return null;
		}
		check(h.body.length <= width && digest(h.body) === h.stamp);
		return decode(h.body);
	}
	function replace(before, next) {
		const body = encode(next);
		check(body.length <= width);
		const stamp = digest(body);
		if (before)
			write(
				"UPDATE aj_head SET body=?,stamp=? WHERE id=1 AND stamp=?",
				body,
				stamp,
				digest(encode(before)),
			);
		else write("INSERT INTO aj_head VALUES(1,?,?)", body, stamp);
	}
	return { all, one, write, insert, row, ledger, read, replace };
}
