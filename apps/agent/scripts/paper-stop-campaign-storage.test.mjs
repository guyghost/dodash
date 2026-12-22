import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { STOP_CAMPAIGN as grid } from "@dodash/models";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	createCampaignJournal,
	openCampaignJournal,
	readCampaignJournal,
} from "./paper-stop-campaign-storage.mjs";

const runId = grid.localId;
const start = { type: "SIMULATE", runId, now: grid.startAt - 1, revision: 0 };
const tick = { type: "TICK", runId, now: grid.firstDueAt, revision: 1 };
const commit = {
	...tick,
	type: "COMMIT",
	now: tick.now + 1,
	coverage: {
		fast: { eligible: 10, attempts: 9, valid: 7 },
		slow: { eligible: 3, attempts: 2, valid: 1 },
	},
};
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "stop-campaign-"));
	const file = join(dir, "journal.sqlite");
	const handles = [];
	onTestFinished(() => {
		for (const handle of handles) handle.close();
		rmSync(dir, { recursive: true, force: true });
	});
	function writer(now) {
		const handle =
			now === undefined
				? createCampaignJournal(file)
				: openCampaignJournal(file, now);
		handles.push(handle);
		return handle;
	}
	return { file, dir, writer };
}
function change(file, sql) {
	const db = new DatabaseSync(file);
	try {
		db.exec(sql);
	} finally {
		db.close();
	}
}

describe("P2.0z V2 — durable offline reservation and evidence", () => {
	it("never creates on inspection or resume, never overwrites a file or sidecar", () => {
		const { file } = fixture();
		expect(() => readCampaignJournal(file)).toThrow();
		expect(() => openCampaignJournal(file, tick.now)).toThrow();
		expect(existsSync(file)).toBe(false);
		writeFileSync(`${file}-wal`, "reserved");
		expect(() => createCampaignJournal(file)).toThrow();
		expect(existsSync(file)).toBe(false);
		expect(readFileSync(`${file}-wal`, "utf8")).toBe("reserved");
		rmSync(`${file}-wal`);
		change(file, "CREATE TABLE foreign_control (id INTEGER)");
		const before = readFileSync(file);
		expect(() => createCampaignJournal(file)).toThrow();
		expect(() => openCampaignJournal(file, tick.now)).toThrow();
		expect(() => readCampaignJournal(file)).toThrow();
		expect(readFileSync(file)).toEqual(before);
	});
	it("replays a committed prefix once, resumes at the next revision and detaches returned snapshots", () => {
		const { file, writer } = fixture();
		const a = writer();
		const first = a.append({ ...start });
		first.totals.candlePosts = 99;
		expect(a.append(tick)).toMatchObject({
			status: "pending",
			cursor: 0,
			totals: { candlePosts: 4, candleRows: 0, decisions: 0 },
		});
		const input = structuredClone(commit);
		const state = a.append(input);
		input.coverage.fast.valid = 0;
		expect(state).toMatchObject({
			status: "waiting",
			cursor: 1,
			totals: {
				candlePosts: 4,
				candleRows: 804,
				decisions: 4,
				...commit.coverage,
			},
		});
		const snap = a.snapshot();
		expect(snap.head).toMatch(/^[a-f0-9]{64}$/);
		expect(snap.events).toEqual([start, tick, commit]);
		snap.events.length = 0;
		snap.state.status = "failed";
		a.close();
		expect(() => a.append(tick)).toThrow();
		const b = writer(commit.now + 1);
		expect(b.snapshot()).toEqual({
			state,
			events: [start, tick, commit],
			head: snap.head,
		});
		const second = { revision: 2, now: grid.firstDueAt + grid.intervalMs };
		b.append({ ...tick, ...second });
		expect(b.append({ ...commit, ...second })).toMatchObject({
			cursor: 2,
			totals: { decisions: 8, candleRows: 812, candlePosts: 8 },
		});
		expect(b.snapshot().head).not.toBe(snap.head);
		expect(readCampaignJournal(file)).toEqual(b.snapshot());
	});
	it("reads pending without writes, then records exactly one LOST on cold resume and vetoes late settlement", () => {
		const { dir, file, writer } = fixture();
		const a = writer();
		a.append(start);
		a.append(tick);
		const before = readFileSync(file);
		expect(readCampaignJournal(file)).toEqual(a.snapshot());
		expect(readFileSync(file)).toEqual(before);
		expect(readdirSync(dir)).toEqual(["journal.sqlite"]);
		expect(() => openCampaignJournal(file)).toThrow();
		const b = writer(tick.now + 1);
		const snap = b.snapshot();
		expect(snap.events).toEqual([
			start,
			tick,
			{ ...tick, type: "LOST", now: tick.now + 1 },
		]);
		expect(snap.state).toMatchObject({
			status: "halted",
			code: "LOST",
			cursor: 0,
			totals: { candlePosts: 4, decisions: 0 },
		});
		expect(() => a.append(commit)).toThrow("CONFLICT");
		expect(() => b.append(commit)).toThrow("TERMINAL");
		b.close();
		expect(writer(tick.now + 2).snapshot()).toEqual(snap);
		expect(readCampaignJournal(file)).toEqual(snap);
	});
	it.each([
		["STOP", "STOPPED"],
		["RATE_LIMIT", "RATE_LIMIT"],
		["COMMIT", "LAG_LIMIT"],
	])(
		"persists %s in flight; no refund or retry, even after restart",
		(type, code) => {
			const { file, writer } = fixture();
			const a = writer();
			a.append(start);
			a.append(tick);
			const end =
				type === "COMMIT"
					? { ...commit, now: tick.now + 900000 }
					: { ...tick, type };
			expect(a.append(end)).toMatchObject({
				status: "halted",
				code,
				cursor: 0,
				totals: { candlePosts: 4, candleRows: 0, decisions: 0 },
			});
			const snapshot = a.snapshot();
			expect(() => a.append(commit)).toThrow("TERMINAL");
			a.close();
			const b = writer(end.now + 1);
			for (const event of [tick, commit, start])
				expect(() => b.append(event)).toThrow("TERMINAL");
			expect(readCampaignJournal(file)).toEqual(snapshot);
		},
	);
	it("rejects a stale reservation and a stale writer after STOP at the same cursor", () => {
		const { writer, file } = fixture();
		const a = writer();
		a.append(start);
		const b = writer(tick.now);
		a.append({ ...tick, type: "STOP" });
		expect(() => b.append(tick)).toThrow("CONFLICT");
		expect(() => b.snapshot()).toThrow("CONFLICT");
		expect(readCampaignJournal(file).state.code).toBe("STOPPED");
	});
	it("rejects non-durable input without advancing, and persists model-domain failure", () => {
		const { writer, file } = fixture();
		const a = writer();
		a.append(start);
		for (const bad of [
			{ type: "ARM" },
			{ type: "RESET" },
			{ ...tick, now: NaN },
			{ ...tick, extra: true },
			{ ...tick, type: "COMMIT" },
		])
			expect(() => a.append(bad)).toThrow();
		expect(a.snapshot().events).toEqual([start]);
		expect(a.append({ ...tick, revision: 2 })).toMatchObject({
			status: "failed",
			code: "INVALID_REVISION",
		});
		expect(writer(tick.now).snapshot()).toEqual(readCampaignJournal(file));
	});
	it.each([
		"DELETE FROM campaign_events WHERE seq=2",
		"DELETE FROM campaign_events WHERE seq=3",
		`UPDATE campaign_events SET head='broken' WHERE seq=1`,
		`UPDATE campaign_events SET event=json_set(event,'$.now',1) WHERE seq=1`,
		`UPDATE campaign_control SET state='{}'`,
		`UPDATE campaign_control SET manifest='{}'`,
		`UPDATE campaign_control SET seq=2`,
		`UPDATE campaign_control SET head='broken'`,
		"DROP TABLE campaign_events",
		"CREATE TABLE extra(id INTEGER)",
	])("rejects divergent, incomplete or foreign evidence: %s", (sql) => {
		const { writer, file } = fixture();
		const a = writer();
		a.append(start);
		a.append(tick);
		a.append(commit);
		change(file, sql);
		expect(() =>
			a.append({ ...tick, revision: 2, now: commit.now + grid.intervalMs }),
		).toThrow();
		a.close();
		expect(() => readCampaignJournal(file)).toThrow();
		expect(() => openCampaignJournal(file, commit.now)).toThrow();
	});
	it("rejects even a single missing byte in the unused last page", () => {
		const { writer, file } = fixture();
		writer().close();
		truncateSync(file, readFileSync(file).length - 1);
		expect(() => readCampaignJournal(file)).toThrow();
		expect(() => openCampaignJournal(file, tick.now)).toThrow();
	});
	it("refuses symlinks and physically truncated files", () => {
		const { writer, file } = fixture();
		const a = writer();
		a.append(start);
		a.close();
		symlinkSync(file, `${file}.link`);
		expect(() => readCampaignJournal(`${file}.link`)).toThrow();
		expect(() => openCampaignJournal(`${file}.link`, tick.now)).toThrow();
		truncateSync(file, 100);
		expect(() => readCampaignJournal(file)).toThrow();
		expect(() => openCampaignJournal(file, tick.now)).toThrow();
	});
});
