// Node only. The caller owns the authorized read channel; no credentials or
// endpoint enter this module. The only generated SQL values are bounded ints.
import { existsSync, lstatSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { stopMarketClockRemoteCloud } from "@dodash/models";
import { createClockCloudStore } from "./clock-cloud-store.mjs";
import { digest } from "./clock-cloud-validate.mjs";
import { readClockRemoteControl } from "./clock-remote-control.mjs";

const checkpointProfile = "clock-remote-checkpoint";
class Incomplete extends Error {}
function refusal(error) {
	return Error(error instanceof Incomplete ? "UNVERIFIED" : "INVALID_PROOF");
}
const pageLimit = 512 * 1024,
	usefulLimit = 8 * 1024 * 1024,
	partLimit = 128 * 1024;
// At most 502 final parts and 64 full-length nonfinal parts fit the budget.
const maxParts = 502 + usefulLimit / partLimit;
const headSQL = `SELECT id,version,substr(root,1,64) AS root,length(CAST(root AS BLOB)) AS size,
 (SELECT count(*) FROM clock_remote_veto) AS veto,
 (SELECT count(*) FROM clock_remote_control) AS controls,
 (SELECT count(*) FROM clock_cloud_log) AS logs,
 (SELECT count(*) FROM clock_cloud_part) AS parts
 FROM clock_cloud_head ORDER BY id LIMIT 2`;
const logsSQL = `SELECT version,substr(kind,1,16) AS kind,parts,substr(root,1,64) AS root,length(CAST(kind AS BLOB)) AS kindSize,length(CAST(root AS BLOB)) AS size FROM clock_cloud_log ORDER BY version LIMIT 503`;
const saleSQL = `SELECT id,seq,substr(identity,1,1024) AS identity,substr(body,1,16384) AS body,length(CAST(identity AS BLOB)) AS identitySize,length(CAST(body AS BLOB)) AS size FROM clock_cloud_sale ORDER BY id LIMIT 2`;
const sizesSQL = `SELECT version,part,length(CAST(body AS BLOB)) AS size,length(CAST(json_quote(body) AS BLOB)) AS encoded FROM clock_cloud_part ORDER BY version,part LIMIT ${maxParts + 1}`;
function check(ok) {
	if (!ok) throw Error("INVALID_PROOF");
}
const integer = (n, min, max) =>
	Number.isSafeInteger(n) && n >= min && n <= max;
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
function text(s, n, max) {
	check(
		typeof s === "string" &&
			integer(n, 1, max) &&
			n === s.length &&
			!/[^\x20-\x7e]/.test(s),
	);
}
function root(row) {
	text(row.root, row.size, 64);
	check(/^[0-9a-f]{64}$/.test(row.root));
}
function controlSQL(seq) {
	check(integer(seq, 1, 4));
	return `SELECT seq,substr(event,1,8192) AS event,substr(state,1,8192) AS state,length(CAST(event AS BLOB)) AS eventSize,length(CAST(state AS BLOB)) AS stateSize FROM clock_remote_control WHERE seq=${seq} LIMIT 2`;
}
function partSQL(offset, count) {
	check(
		integer(offset, 0, maxParts - 1) && integer(count, 1, maxParts - offset),
	);
	// Recheck the encoded budget inside SQLite in case rows changed after sizing.
	return `SELECT version,part,CASE WHEN sum(length(CAST(json_quote(body) AS BLOB))+128) OVER ()<=${pageLimit - 4096} THEN body END AS body FROM (SELECT version,part,body FROM clock_cloud_part ORDER BY version,part LIMIT ${count} OFFSET ${offset}) ORDER BY version,part`;
}
// Do not use a nullable scalar subquery: a missing key must not look like a
// cleared alarm. Retain the SQL evidence on both sides of the paged reads.
async function readCheckpoint(read) {
	const metadata = await read(
		"SELECT key,typeof(value) AS alarmType FROM _cf_METADATA WHERE key=1 LIMIT 2",
		"key alarmType",
	);
	if (!metadata.length) throw new Incomplete();
	check(
		metadata.length === 1 &&
			metadata[0].key === 1 &&
			metadata[0].alarmType === "null",
	);
	const rows = await read(
		"SELECT id,substr(body,1,4096) AS body,length(CAST(body AS BLOB)) AS size FROM clock_remote_checkpoint ORDER BY id LIMIT 2",
		"id body size",
	);
	if (!rows.length) throw new Incomplete();
	const [row] = rows;
	check(rows.length === 1 && row.id === 1);
	text(row.body, row.size, 4096);
	const checkpoint = JSON.parse(row.body);
	check(JSON.stringify(checkpoint) === row.body);
	return { metadata: metadata[0], checkpoint };
}
async function readHead(read) {
	const heads = await read(
		headSQL,
		"id version root size veto controls logs parts",
	);
	const [head] = heads;
	check(
		heads.length === 1 &&
			head.id === 1 &&
			head.veto === 0 &&
			integer(head.version, 1, 502) &&
			head.logs === head.version &&
			integer(head.controls, 1, 4) &&
			integer(head.parts, head.logs, maxParts),
	);
	root(head);
	return head;
}
async function readControl(read, head) {
	const control = [];
	for (let seq = 1; seq <= head.controls; seq++) {
		const rows = await read(
			controlSQL(seq),
			"seq event state eventSize stateSize",
		);
		const [r] = rows;
		check(rows.length === 1 && r.seq === seq);
		text(r.event, r.eventSize, pageLimit);
		text(r.state, r.stateSize, pageLimit);
		control.push({ seq, event: r.event, state: r.state });
	}
	return control;
}
// Plan pages by JSON-escaped bytes rather than character count. Never split a
// SQLite part, accept an empty final chunk or silently omit orphaned parts.
function plan(logs, sizes) {
	let cursor = 0,
		total = 0,
		cost = 0,
		offset = 0;
	const pages = [];
	for (const [index, row] of logs.entries()) {
		check(row.version === index + 1 && integer(row.parts, 1, 17));
		text(row.kind, row.kindSize, 16);
		root(row);
		for (let part = 0; part < row.parts; part++) {
			const m = sizes[cursor];
			check(
				m.version === row.version &&
					m.part === part &&
					integer(m.size, 1, partLimit),
			);
			check(part === row.parts - 1 || m.size === partLimit);
			check(integer(m.encoded, m.size + 2, 2 * m.size + 2));
			total += m.size;
			check(total <= usefulLimit);
			if (cost + m.encoded + 128 > pageLimit - 4096) {
				pages.push([offset, cursor - offset]);
				offset = cursor;
				cost = 0;
			}
			cost += m.encoded + 128;
			cursor++;
		}
	}
	check(cursor === sizes.length);
	pages.push([offset, cursor - offset]);
	return pages;
}

// Import only scalar bindings into a fresh in-memory DB. The shared store's
// own reader checks every intermediate root, canonical command and sale row.
function restore(head, logs, parts, sale) {
	const db = new DatabaseSync(":memory:");
	try {
		const store = createClockCloudStore({
			sql: {
				exec(sql) {
					const stmt = db.prepare(sql);
					if (!stmt.columns().length) return stmt.run();
					return { toArray: () => stmt.all() };
				},
			},
		});
		db.prepare("INSERT INTO clock_cloud_head VALUES(1,?,?)").run(
			head.version,
			head.root,
		);
		const log = db.prepare("INSERT INTO clock_cloud_log VALUES(?,?,?,?)");
		for (const r of logs) log.run(r.version, r.kind, r.parts, r.root);
		const part = db.prepare("INSERT INTO clock_cloud_part VALUES(?,?,?)");
		for (const r of parts) part.run(r.version, r.part, r.body);
		for (const r of sale)
			db.prepare("INSERT INTO clock_cloud_sale VALUES(1,?,?,?)").run(
				r.seq,
				r.identity,
				r.body,
			);
		return store.exportProof();
	} finally {
		db.close();
	}
}

// Keep the individual pages, not only a claimed reconstructed proof. An
// offline consumer can repeat every bound and both head checks without SQL.
async function collect(query, profile) {
	check(profile === "clock-remote" || profile === checkpointProfile);
	const strict = profile === checkpointProfile;
	const data = [];
	async function read(sql, fields) {
		check(data.length < 32);
		const response = await query(sql);
		check(
			integer(response.bytes, 1, pageLimit) && Array.isArray(response.rows),
		);
		check(bytes(response.rows) <= response.bytes);
		const rows = structuredClone(response.rows);
		const names = fields.split(" ");
		for (const row of rows)
			check(
				Object.keys(row).length === names.length &&
					names.every((k) => Object.hasOwn(row, k)),
			);
		// Normalize column order across SQLite drivers.
		const normalized = rows.map((r) =>
			Object.fromEntries(names.map((k) => [k, r[k]])),
		);
		data.push({ rows: normalized, bytes: response.bytes });
		return normalized;
	}
	const head = await readHead(read);
	const control = await readControl(read, head);
	const state = readClockRemoteControl(control, profile);
	if (strict && state.status !== "ended") throw new Incomplete();
	const extra = strict ? await readCheckpoint(read) : null;
	const logs = await read(logsSQL, "version kind parts root kindSize size");
	const sizes = await read(sizesSQL, "version part size encoded");
	check(
		logs.length === head.logs &&
			sizes.length === head.parts &&
			logs.at(-1).root === head.root,
	);
	const pages = plan(logs, sizes);
	check(
		data.length + pages.length + 2 + control.length + (strict ? 2 : 0) <= 32,
	);
	const parts = [];
	for (const [offset, count] of pages) {
		const rows = await read(partSQL(offset, count), "version part body");
		check(rows.length === count);
		for (const r of rows) {
			const m = sizes[parts.length];
			check(r.version === m.version && r.part === m.part);
			text(r.body, m.size, partLimit);
			check(bytes(r.body) === m.encoded);
			parts.push(r);
		}
	}
	const sale = await read(saleSQL, "id seq identity body identitySize size");
	check(sale.length <= 1);
	for (const r of sale) {
		check(r.id === 1 && integer(r.seq, 2, 249));
		text(r.identity, r.identitySize, 1024);
		text(r.body, r.size, pageLimit);
	}
	if (strict) check(same(extra, await readCheckpoint(read)));
	check(same(control, await readControl(read, head)));
	check(same(head, await readHead(read)));
	const useful = { head, control, logs, parts, sale, ...extra };
	const size = bytes(useful);
	check(size <= usefulLimit);
	const proof = restore(head, logs, parts, sale);
	// The outer ledger must describe this exact inner boot and seal, not a
	// different well-formed session. Preserve incomplete histories for audit.
	if (state.bootId) check(state.bootId === proof.runtime?.bootId);
	if (state.digest) check(state.digest === proof.seal?.digest);
	if (state.status === "ended") {
		const cloud = stopMarketClockRemoteCloud(proof.state);
		check(
			head.version === 502 &&
				proof.state.status === "ended" &&
				proof.state.code === "MATCH",
		);
		check(
			same(JSON.parse(control[2].event).cloud, {
				...cloud,
				status: "sealed",
				code: "SEALED",
			}),
		);
		check(same(JSON.parse(control[3].event).cloud, cloud));
	}
	if (strict) {
		const { object, at, version, image, bootId } = state;
		const { checkpoint } = extra;
		check(
			object === "P2.1y2-v1" &&
				state.mode === profile &&
				state.code === "RECORDED",
		);
		check(
			checkpoint.prefix.ackAt >= JSON.parse(control[1].event).now &&
				checkpoint.verifiedAt <= JSON.parse(control[2].event).now,
		);
		const { validateRemoteCheckpoint } = await import(
			"./clock-remote-witness.mjs"
		);
		check(
			(await validateRemoteCheckpoint(
				checkpoint,
				{ object, at, version, image, bootId },
				proof,
			)) === true,
		);
	}
	return {
		proof,
		extra,
		exported: {
			state,
			root: head.root,
			hash: digest(useful),
			bytes: size,
			pages: data.length,
			data,
		},
	};
}

/** query(sql: string) returns { rows: object[], bytes: rawResponseByteCount }. */
export async function readClockRemoteExport(query, profile = "clock-remote") {
	try {
		return (await collect(query, profile)).exported;
	} catch (error) {
		throw refusal(error);
	}
}
export async function validateClockRemoteExport(
	input,
	profile = "clock-remote",
) {
	try {
		let cursor = 0;
		const { proof, exported, extra } = await collect(
			() => input.data[cursor++],
			profile,
		);
		check(same(input, exported));
		const { state, root, hash, bytes, pages } = exported;
		return {
			proof,
			control: state,
			read: { state, root, hash, bytes, pages },
			...(extra ? { checkpoint: extra.checkpoint, alarmCleared: true } : {}),
		};
	} catch (error) {
		throw refusal(error);
	}
}
export async function readClockRemoteSnapshot(file, profile = "clock-remote") {
	let db;
	try {
		const info = lstatSync(file);
		check(info.isFile() && info.nlink === 1 && (info.mode & 0o777) === 0o600);
		check(
			["-wal", "-shm", "-journal"].every(
				(suffix) => !existsSync(file + suffix),
			),
		);
		// A downloaded snapshot cannot need recovery. Immutable mode also prevents
		// SQLite from creating sidecars for an otherwise clean WAL-mode database.
		db = new DatabaseSync(`${pathToFileURL(file).href}?immutable=1&mode=ro`, {
			readOnly: true,
		});
		db.exec("PRAGMA query_only=ON;PRAGMA trusted_schema=OFF");
		if (profile === checkpointProfile) {
			const objects = db
				.prepare(
					"SELECT type FROM sqlite_schema WHERE name IN ('_cf_METADATA','clock_remote_checkpoint')",
				)
				.all();
			if (objects.length !== 2) throw new Incomplete();
			check(
				objects.every((row) => row.type === "table") &&
					db.prepare("PRAGMA quick_check(1)").get().quick_check === "ok",
			);
		}
		return (
			await collect((sql) => {
				const rows = db.prepare(sql).all();
				return { rows, bytes: bytes(rows) };
			}, profile)
		).exported;
	} catch (error) {
		throw refusal(error);
	} finally {
		db?.close();
	}
}
