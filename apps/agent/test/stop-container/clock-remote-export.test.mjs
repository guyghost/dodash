import { randomUUID } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { clockSimulation } from "../../scripts/paper-stop-market-clock-injected.mjs";
import { runInjectedMarketClock } from "../../scripts/paper-stop-market-clock-runner.mjs";
import { T } from "../../scripts/paper-stop-market-relay-fixture.mjs";
import { computeMarketWindow } from "../../scripts/paper-stop-market-window-engine.mjs";
import { windowCandles } from "../../scripts/paper-stop-market-window-fixture.mjs";
import { createClockCloudStore } from "./clock-cloud-store.mjs";
import { genesis, makeFrame } from "./clock-cloud-wire.mjs";
import { auditClockRemote } from "./clock-remote-audit.mjs";
import { clockRemoteControl } from "./clock-remote-control.mjs";
import {
	readClockRemoteExport,
	readClockRemoteSnapshot,
	validateClockRemoteExport,
} from "./clock-remote-export.mjs";

const dir = mkdtempSync(join(tmpdir(), "clock-remote-"));
const file = join(dir, "fixture.sqlite");
let db, first, second;
const size = (x) => Buffer.byteLength(JSON.stringify(x));
function query(sql) {
	expect(typeof sql).toBe("string");
	expect(sql).toMatch(/^SELECT /);
	expect(sql).not.toContain(";");
	const rows = db.prepare(sql).all();
	return { rows, bytes: size({ rows }) };
}
function storage(db) {
	return {
		sql: {
			exec(sql, ...params) {
				const stmt = db.prepare(sql);
				if (stmt.columns().length)
					return { toArray: () => stmt.all(...params) };
				return { rowsWritten: stmt.run(...params).changes };
			},
		},
		transactionSync(fn) {
			db.exec("BEGIN");
			try {
				fn();
				db.exec("COMMIT");
			} catch (e) {
				db.exec("ROLLBACK");
				throw e;
			}
		},
		sync: async () => {},
	};
}
afterAll(() => {
	db?.close();
	rmSync(dir, { recursive: true, force: true });
});
beforeAll(async () => {
	db = new DatabaseSync(file);
	chmodSync(file, 0o600);
	const fixture = storage(db),
		cloud = createClockCloudStore(fixture),
		control = clockRemoteControl(fixture);
	const session = "P2.1x-injected-v1",
		bootId = randomUUID();
	const at = Date.UTC(2026, 11, 27, 17, 45);
	await control.append({
		type: "TICK",
		probeAt: String(at),
		scheduledTime: at,
		now: at,
		object: "P2.1y-v1",
		mode: "clock-remote",
		version: randomUUID(),
		image: `sha256:${"a".repeat(64)}`,
	});
	// This is a local journal, not a Linux WALL or a successful remote control.
	await control.append({ type: "RECOVER" });
	await cloud.reserve(session);
	await cloud.ready({
		node: "22.23.3",
		platform: "darwin",
		arch: "arm64",
		bootId,
	});
	let seq = 0,
		previous = genesis;
	const frame = (kind, data) =>
		makeFrame(session, bootId, ++seq, previous, kind, data);
	const source = mkdtempSync(join(dir, "source-"));
	await computeMarketWindow(T + 60000, windowCandles(T + 60000, 12), source);
	await runInjectedMarketClock(
		source,
		clockSimulation(),
		undefined,
		async (kind, data) => {
			previous = (await cloud.accept(frame(kind, data))).digest;
		},
	);
	await cloud.seal(
		frame("SEAL", {
			trace: JSON.parse(readFileSync(join(source, "clock-trace.json"), "utf8")),
			acks: Array(249).fill(0),
		}),
	);
	await cloud.stopped();
	first = await readClockRemoteExport(query);
	const before = readFileSync(file);
	second = await readClockRemoteSnapshot(file);
	expect(readFileSync(file).equals(before)).toBe(true);
}, 300000);

it("reconstructs the full >2 MiB journal twice with bounded pages and independent overhead", async () => {
	expect(first.bytes).toBeGreaterThan(2 * 1024 * 1024);
	expect(first.bytes).toBeLessThanOrEqual(8 * 1024 * 1024);
	expect(first.pages).toBeLessThanOrEqual(32);
	expect(Math.max(...first.data.map((p) => p.bytes))).toBeLessThanOrEqual(
		512 * 1024,
	);
	expect(first.hash).toBe(second.hash);
	expect(first.root).toBe(second.root);
	const { proof } = await validateClockRemoteExport(
		JSON.parse(JSON.stringify(second)),
	);
	expect(proof.state).toMatchObject({
		status: "ended",
		mode: "INJECTED",
		code: "MATCH",
		saleSeq: 246,
	});
	expect(proof.frames.length).toBe(249);
}, 60000);

it("does not turn a local journal, missing evidence or a single read into a remote verdict", async () => {
	for (const pair of [
		[first, second],
		[first, null],
		[first, first],
	]) {
		const result = await auditClockRemote(...pair, join(dir, "forbidden"), {
			sale: true,
			chronology: true,
			dormant: true,
		});
		expect(result).toMatchObject({ verdict: "UNVERIFIED", clock: null });
	}
}, 60000);

it.each([
	["missing part", "DELETE FROM clock_cloud_part WHERE version=3 AND part=1"],
	["orphan part", "INSERT INTO clock_cloud_part VALUES(503,0,'extra')"],
	[
		"oversized part",
		"UPDATE clock_cloud_part SET body=body||'X' WHERE version=3 AND part=0",
	],
	[
		"embedded NUL",
		"UPDATE clock_cloud_part SET body=body||char(0) WHERE version=3 AND part=1",
	],
	["wrong sale", "UPDATE clock_cloud_sale SET body='{}'"],
	["veto", "INSERT INTO clock_remote_veto VALUES(1,'UNCERTAIN',0)"],
	[
		"mixed session",
		"UPDATE clock_cloud_part SET body=replace(body,'injected','imposter') WHERE version=1",
	],
	[
		"wrong intermediate root",
		"UPDATE clock_cloud_log SET root=lower(hex(zeroblob(32))) WHERE version=3",
	],
])(
	"rejects %s in SQLite",
	async (_, sql) => {
		db.exec("BEGIN");
		try {
			db.exec(sql);
			await expect(readClockRemoteExport(query)).rejects.toThrow(
				"INVALID_PROOF",
			);
		} finally {
			db.exec("ROLLBACK");
		}
	},
	30000,
);

it.each([
	"permutation",
	"changed head",
	"changed control",
	"large response",
	"reported short",
	"wrong length",
	"free-form error",
])("rejects %s without propagating query data", async (fault) => {
	let heads = 0,
		controls = 0;
	const altered = (sql) => {
		const r = query(sql);
		if (sql.includes("FROM clock_cloud_head")) heads++;
		if (sql.includes("FROM clock_remote_control WHERE seq=1")) controls++;
		if (fault === "free-form error") throw Error("not-for-output");
		if (fault === "large response") r.bytes = 524289;
		if (fault === "reported short") r.bytes = 1;
		if (fault === "changed head" && heads === 2 && r.rows[0]?.root)
			r.rows[0].root = "b".repeat(64);
		if (fault === "changed control" && controls === 2 && r.rows[0]?.event)
			r.rows[0].event = "{}";
		if (fault === "permutation" && sql.includes("OFFSET")) r.rows.reverse();
		if (fault === "wrong length" && r.rows[0]?.encoded) r.rows[0].encoded++;
		return r;
	};
	await expect(readClockRemoteExport(altered)).rejects.toThrow(
		/^INVALID_PROOF$/,
	);
});

it.each([
	["8 MiB useful budget", 65],
	["32-page encoded budget", 25],
])(
	"rejects a plan over the %s before downloading fragments",
	async (_, count) => {
		let downloaded = false;
		const altered = (sql) => {
			const r = query(sql);
			if (sql.includes("OFFSET")) downloaded = true;
			if (r.rows[0]?.encoded) {
				for (const row of r.rows.slice(0, count)) {
					row.size = 131072;
					row.encoded = 2 * row.size + 2;
				}
				r.bytes = size(r.rows);
			}
			return r;
		};
		await expect(readClockRemoteExport(altered)).rejects.toThrow(
			"INVALID_PROOF",
		);
		expect(downloaded).toBe(false);
	},
);

it("refuses symlinks, non-private snapshots and sidecar-dependent exports", async () => {
	const path = join(dir, "copy.sqlite");
	symlinkSync(file, path);
	await expect(readClockRemoteSnapshot(path)).rejects.toThrow("INVALID_PROOF");
	rmSync(path);
	copyFileSync(file, path);
	chmodSync(path, 0o644);
	await expect(readClockRemoteSnapshot(path)).rejects.toThrow("INVALID_PROOF");
	chmodSync(path, 0o600);
	writeFileSync(`${path}-wal`, "", { mode: 0o600 });
	await expect(readClockRemoteSnapshot(path)).rejects.toThrow("INVALID_PROOF");
});

it("distinguishes two valid exports with different control identities even when the transport root is identical", async () => {
	const version = randomUUID();
	db.exec("BEGIN");
	try {
		const [{ state }] = db
			.prepare("SELECT state FROM clock_remote_control WHERE seq=1")
			.all();
		const previous = JSON.parse(state).version;
		db.prepare(
			"UPDATE clock_remote_control SET state=replace(state,?,?), event=replace(event,?,?)",
		).run(previous, version, previous, version);
		const other = await readClockRemoteExport(query);
		expect(other.root).toBe(first.root);
		expect(other.hash).not.toBe(first.hash);
		const result = await auditClockRemote(first, other, join(dir, "forbidden"));
		expect(result).toMatchObject({ verdict: "MISMATCH", clock: null });
	} finally {
		db.exec("ROLLBACK");
	}
}, 60000);

it("rejects a fabricated offline summary even when the pages are valid", async () => {
	const changed = { ...second, hash: "b".repeat(64) };
	const result = await auditClockRemote(first, changed, join(dir, "forbidden"));
	expect(result).toMatchObject({ verdict: "MISMATCH", clock: null });
}, 60000);
