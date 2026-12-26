import {
	chmodSync,
	copyFileSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	initialStopMarketClockRemote,
	resolveStopMarketClockRemote,
} from "@dodash/models";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { replayClockCloud } from "./clock-cloud-replay.mjs";
import { createClockCloudStore } from "./clock-cloud-store.mjs";
import { auditClockRemote } from "./clock-remote-audit.mjs";
import { reconstructClockRemote } from "./clock-remote-bench.mjs";
import {
	readClockRemoteExport,
	readClockRemoteSnapshot,
	validateClockRemoteExport,
} from "./clock-remote-export.mjs";
import { makeRemoteCheckpoint } from "./clock-remote-witness.mjs";

// Only the pre-existing transport projection and cold native computation are
// doubles. No historical data, no Linux run, no relabelling of an injected run.
vi.mock("./clock-cloud-store.mjs", async (load) => {
	const real = await load();
	return {
		createClockCloudStore(input) {
			const store = real.createClockCloudStore(input);
			return { ...store, exportProof: () => structuredClone(proof) };
		},
	};
});
vi.mock("./clock-cloud-replay.mjs", () => ({
	replayClockCloud: vi.fn(async () => ({ code: "PASS", observations: 120 })),
}));
const dir = mkdtempSync(join(tmpdir(), "clock-export-test-")),
	a = join(dir, "a"),
	b = join(dir, "b");
const profile = "clock-remote-checkpoint",
	at = Date.UTC(2026, 11, 26),
	object = "P2.1y2-v1";
const bootId = "69d1019f-da78-423d-90ba-41f376cd7928",
	version = "7eace62d-552f-4fb9-8cfe-7c0ffc157815",
	image = `sha256:${"a".repeat(64)}`;
const target = {
	at,
	version,
	image,
	stoppedAt: at + 750000,
	firstAt: at + 870000,
	secondAt: at + 870001,
};
const session = "P2.1x-v1",
	digest = "c".repeat(64);
const state = {
	mode: "WALL",
	session,
	bootId,
	seq: 250,
	digest,
	ack: null,
	saleSeq: 246,
	status: "ended",
	code: "MATCH",
};
const runtime = { node: "22.23.3", platform: "linux", arch: "x64", bootId };
const frames = Array.from({ length: 249 }, (_, i) => ({
	session,
	seq: i + 1,
	digest: (i + 1).toString(16).padStart(64, "0"),
	data: {
		event: {
			type:
				i === 1
					? "START"
					: i === 247
						? "PUBLISH"
						: i === 248
							? "VERIFIED"
							: "BOOK",
			step: { book: { revision: 12 } },
			hash: "f".repeat(64),
		},
	},
}));
const proof = {
	session,
	runtime,
	state,
	frames,
	seal: { previous: frames.at(-1).digest, digest },
};
const checkpoint = makeRemoteCheckpoint(
	{ object, at, version, image, bootId },
	frames,
	{
		startAckAt: at + 3000,
		openedAt: at + 3100,
		checkpointAt: at + 100000,
		publishAckAt: at + 710000,
		freezeAt: at + 711000,
		checkedAt: at + 719000,
		verifiedAt: at + 720000,
	},
);
let db, first, second;
const query = (sql) => {
	const rows = db.prepare(sql).all();
	return { rows, bytes: Buffer.byteLength(JSON.stringify(rows)) };
};
afterAll(() => {
	db?.close();
	rmSync(dir, { recursive: true, force: true });
});
beforeAll(async () => {
	db = new DatabaseSync(a);
	chmodSync(a, 0o600);
	createClockCloudStore({ sql: { exec: (sql) => db.exec(sql) } });
	db.exec(`CREATE TABLE _cf_METADATA(key INTEGER PRIMARY KEY,value BLOB);
 INSERT INTO _cf_METADATA VALUES(1,NULL),(2,123);
 CREATE TABLE clock_remote_checkpoint(id INTEGER PRIMARY KEY,body TEXT NOT NULL);
 CREATE TABLE clock_remote_control(seq INTEGER PRIMARY KEY,event TEXT,state TEXT);
 CREATE TABLE clock_remote_veto(id INTEGER PRIMARY KEY,code TEXT,at INTEGER);
 INSERT INTO clock_cloud_head VALUES(1,502,'${digest}');
 WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<502)
 INSERT INTO clock_cloud_log SELECT i,'FRAME',1,'${digest}' FROM n;
 INSERT INTO clock_cloud_part SELECT version,0,'{}' FROM clock_cloud_log;`);
	db.prepare("INSERT INTO clock_remote_checkpoint VALUES(1,?)").run(
		JSON.stringify(checkpoint),
	);
	let control = initialStopMarketClockRemote(),
		seq = 0;
	for (const event of [
		{
			type: "TICK",
			probeAt: String(at),
			scheduledTime: at,
			now: at,
			object,
			mode: profile,
			version,
			image,
		},
		{ type: "READY", now: at + 2000, startedAt: at + 1, ...runtime, image },
		{
			type: "SEALED",
			now: at + 730000,
			cloud: { ...state, status: "sealed", code: "SEALED" },
		},
		{
			type: "STOPPED",
			now: at + 740000,
			cloud: state,
			destroyed: true,
			inFlight: false,
			alarm: false,
		},
	]) {
		control = resolveStopMarketClockRemote(control, event, profile);
		db.prepare("INSERT INTO clock_remote_control VALUES(?,?,?)").run(
			++seq,
			JSON.stringify(event),
			JSON.stringify(control),
		);
	}
	expect(control.code).toBe("RECORDED");
	copyFileSync(a, b);
	chmodSync(b, 0o600);
	first = await readClockRemoteSnapshot(a, profile);
	second = await readClockRemoteSnapshot(b, profile);
});
const checks = { target, sale: true, chronology: true, dormant: true };
it.each([
	["unknown alarm", "DELETE FROM _cf_METADATA WHERE key=1", "UNVERIFIED"],
	[
		"incomplete control",
		"DELETE FROM clock_remote_control WHERE seq=4",
		"UNVERIFIED",
	],
	[
		"wrong type",
		"UPDATE _cf_METADATA SET value='null' WHERE key=1",
		"INVALID_PROOF",
	],
	[
		"armed alarm",
		"UPDATE _cf_METADATA SET value=1 WHERE key=1",
		"INVALID_PROOF",
	],
	[
		"late veto",
		"INSERT INTO clock_remote_veto VALUES(1,'EXPIRED',0)",
		"INVALID_PROOF",
	],
	["absent witness", "DELETE FROM clock_remote_checkpoint", "UNVERIFIED"],
	[
		"extra witness",
		"INSERT INTO clock_remote_checkpoint VALUES(2,'{}')",
		"INVALID_PROOF",
	],
	["wrong id", "UPDATE clock_remote_checkpoint SET id=2", "INVALID_PROOF"],
	[
		"noncanonical",
		"UPDATE clock_remote_checkpoint SET body=body||' '",
		"INVALID_PROOF",
	],
	[
		"oversize",
		"UPDATE clock_remote_checkpoint SET body=hex(zeroblob(2050))",
		"INVALID_PROOF",
	],
	[
		"wrong ACK",
		"UPDATE clock_remote_checkpoint SET body=json_set(body,'$.frozen.seq',247)",
		"INVALID_PROOF",
	],
	[
		"wrong prefix",
		"UPDATE clock_remote_checkpoint SET body=json_set(body,'$.prefix.head','foreign')",
		"INVALID_PROOF",
	],
	[
		"premature ACK",
		`UPDATE clock_remote_checkpoint SET body=json_set(body,'$.prefix.ackAt',${at + 1999})`,
		"INVALID_PROOF",
	],
	[
		"ACK after seal",
		`UPDATE clock_remote_checkpoint SET body=json_set(body,'$.verifiedAt',${at + 730001})`,
		"INVALID_PROOF",
	],
])("V5: rejects %s in SQLite", async (_, sql, code) => {
	db.exec("BEGIN");
	try {
		db.exec(sql);
		await expect(readClockRemoteExport(query, profile)).rejects.toThrow(code);
	} finally {
		db.exec("ROLLBACK");
	}
});
it.each(["_cf_METADATA", "clock_remote_checkpoint"])(
	"V5: also rechecks %s after the paged reads",
	async (table) => {
		let count = 0;
		function changing(sql) {
			const result = query(sql);
			if (sql.includes(`FROM ${table}`) && ++count === 2) {
				const [r] = result.rows;
				if (table === "_cf_METADATA") r.alarmType = "real";
				else r.body = r.body.replace(String(at + 719000), String(at + 719001));
			}
			return result;
		}
		await expect(readClockRemoteExport(changing, profile)).rejects.toThrow(
			"INVALID_PROOF",
		);
		expect(count).toBe(2);
	},
);
it("V5: witness timestamp substitutions change the exported content hash and block the pair", async () => {
	db.exec("BEGIN");
	try {
		db.exec(
			`UPDATE clock_remote_checkpoint SET body=json_set(body,'$.checkedAt',${at + 719001})`,
		);
		const other = await readClockRemoteExport(query, profile);
		expect(other.hash).not.toBe(first.hash);
		expect(
			(await auditClockRemote(first, other, "mock", checks, profile)).verdict,
		).toBe("MISMATCH");
	} finally {
		db.exec("ROLLBACK");
	}
});
it("V5: neither a stale pair nor unsupported external acquisition metadata authorizes replay", async () => {
	vi.mocked(replayClockCloud).mockClear();
	for (const row of [
		undefined,
		{ ...target, stoppedAt: at + 739999 },
		{ ...target, firstAt: at + 869999 },
		{ ...target, secondAt: target.firstAt },
	])
		expect(
			(
				await auditClockRemote(
					first,
					second,
					"mock",
					{ ...checks, target: row },
					profile,
				)
			).verdict,
		).toBe("UNVERIFIED");
	expect(
		(
			await auditClockRemote(
				first,
				second,
				"mock",
				{ ...checks, target: { ...target, image: "other" } },
				profile,
			)
		).verdict,
	).toBe("MISMATCH");
	expect(replayClockCloud).not.toHaveBeenCalled();
});
it("V5: only two independently acquired reads with an intact witness reach cold replay", async () => {
	const result = await auditClockRemote(first, second, "mock", checks, profile);
	expect(result.verdict).toBe("MATCH");
	expect(replayClockCloud).toHaveBeenCalledWith(proof, "mock");
	expect((await auditClockRemote(first, second, "mock", checks)).verdict).toBe(
		"MISMATCH",
	);
	await expect(readClockRemoteSnapshot(a)).rejects.toThrow("INVALID_PROOF");
	const metadata = await validateClockRemoteExport(first, profile);
	expect(metadata.checkpoint).toEqual(checkpoint);
	expect(metadata.alarmCleared).toBe(true);
	expect(first.pages).toBeLessThanOrEqual(32);
});
it("V5: the offline bench preserves the independent target and witness but does not award MATCH", async () => {
	const targetPath = join(dir, "release"),
		out = join(dir, "out");
	writeFileSync(targetPath, JSON.stringify(target), { mode: 0o600 });
	const report = await reconstructClockRemote(targetPath, a, b, out, profile);
	expect(report).toMatchObject({
		protocol: "P2.1y2",
		checkpoint: true,
		alarmCleared: true,
		verdict: "UNVERIFIED",
	});
	for (const [name, value] of [
		["target", target],
		["checkpoint", checkpoint],
		["proof", proof],
	]) {
		const file = join(out, `${name}.json`);
		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(value);
	}
});
