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
import {
	autonomousQualificationImage as image,
	initialAutonomousQualification,
	autonomousQualificationOwner as owner,
	resolveAutonomousQualification,
} from "@dodash/models";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createJournalStorage } from "./journal-node.mjs";
import { auditQualification } from "./qualification-audit.mjs";
import { checkQualificationSettlement } from "./qualification-audit-economy.mjs";
import { runQualificationSegment } from "./qualification-engine.mjs";
import {
	qualificationJournal,
	replayQualification,
} from "./qualification-journal.mjs";
import { reply } from "./wire.mjs";

const dir = mkdtempSync(join(tmpdir(), "qualification-audit-"));
const source = join(dir, "source.sqlite");
const version = "7eace62d-552f-4fb9-8cfe-7c0ffc157815",
	probeAt = Date.UTC(2026, 11, 28);
let rows;
// In-process port, real native engine and SQLite. No Worker deployment, socket,
// historical export, or archived outputs in this fixture.
beforeAll(async () => {
	const storage = createJournalStorage(source),
		engine = createAutonomousEngine();
	chmodSync(source, 0o600);
	let at = probeAt + 53833,
		candidate;
	const now = () => ++at,
		signal = new AbortController().signal;
	const port = {
		async request(_, { body }) {
			const frame = JSON.parse(body);
			let result;
			if (frame.kind === "CANDIDATE")
				candidate = result = await engine.candidate(frame.data);
			else if (frame.kind === "PUBLISH")
				result = await engine.publish(candidate);
			else {
				result = await engine.book(frame.data);
				if (!result.fill) result = { unchanged: frame.parentHash };
			}
			return {
				status: 200,
				redirected: false,
				headers: new Map([["content-type", "application/json"]]),
				body: new Blob([JSON.stringify(reply(frame, result))]).stream(),
			};
		},
	};
	try {
		const identity = { owner, version, probeAt };
		const journal = qualificationJournal(storage);
		await journal.append({
			type: "TICK",
			at: now(),
			...identity,
			image,
			scheduledTime: probeAt + 53000,
		});
		await journal.append({
			type: "START",
			at: now(),
			alarmAt: probeAt + 360000,
			running: false,
		});
		await journal.append({
			type: "READY",
			at: now(),
			status: 403,
			bytes: 0,
			attempts: 1,
		});
		await runQualificationSegment({ journal, port, signal, now });
		const resumed = qualificationJournal(storage),
			{ root, state } = resumed.read();
		await resumed.append({
			type: "RESUME",
			at: now(),
			...identity,
			root,
			generation: state.generation,
			bookHash: state.bookHash,
		});
		await runQualificationSegment({ journal: resumed, port, signal, now });
		await resumed.append({
			type: "STOP",
			at: now(),
			...identity,
			root: resumed.read().root,
		});
		await resumed.append({
			type: "CLOSED",
			at: now(),
			running: false,
			inFlight: false,
			alarmAt: null,
		});
		rows = resumed.read().rows;
		storage.db.exec(
			"CREATE TABLE _cf_METADATA(key INTEGER PRIMARY KEY,value BLOB);INSERT INTO _cf_METADATA VALUES(1,NULL)",
		);
	} finally {
		storage.close();
		await engine.close();
	}
}, 120000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function pair(edit) {
	const base = mkdtempSync(join(dir, "case-"));
	const files = ["one.sqlite", "two.sqlite"].map((name) => join(base, name));
	copyFileSync(source, files[0]);
	if (edit) {
		const db = new DatabaseSync(files[0]);
		try {
			edit(db);
		} finally {
			db.close();
		}
	}
	copyFileSync(files[0], files[1]);
	return { version, probeAt, files, supervisor: "RECORDED" };
}
it("V3: CLOSED cannot replace an independent post-sync Cron confirmation", async () => {
	const { files, version, probeAt } = pair();
	const input = { files, version, probeAt };
	expect(await auditQualification(input)).toEqual({ verdict: "UNVERIFIED" });
	expect(await auditQualification({ ...input, supervisor: null })).toEqual({
		verdict: "UNVERIFIED",
	});
	for (const supervisor of [
		"UNCERTAIN",
		"STOP",
		"RECORDED ",
		true,
		{ code: "RECORDED" },
	]) {
		expect(await auditQualification({ ...input, supervisor })).toEqual({
			verdict: "MISMATCH",
		});
	}
});
function change(rows) {
	return (db) => {
		let state = initialAutonomousQualification(),
			root = digest(["P2.1z4-v1", state]);
		db.exec("DELETE FROM qualification");
		const insert = db.prepare(
			"INSERT INTO qualification(id,event,payload,root) VALUES(?,?,?,?)",
		);
		for (const [index, row] of rows.entries()) {
			const { event, payload } = row;
			if (event.type === "STOP") event.root = root;
			state = resolveAutonomousQualification(state, event);
			row.root = root = digest([root, index + 1, event, payload, state]);
			insert.run(
				index + 1,
				JSON.stringify(event),
				JSON.stringify(payload),
				root,
			);
		}
	};
}

it("V3: two closed SQL exports, cold native C1–3, SWI A/B/C for C1–2 and one independently priced sale", async () => {
	const input = pair();
	const result = await auditQualification(input);
	expect(result).toMatchObject({
		verdict: "MATCH",
		rows: 22,
		root: rows.at(-1).root,
		checkpointRoot: rows[10].root,
		bookHash: rows[19].event.bookHash,
		posts: 8,
		oracleVectors: 2,
		revisions: 3,
		sales: 1,
		bidLevels: 2,
		feeBps: 6,
		alarmCleared: true,
	});
	expect(result.absoluteErrorUsd).toBeLessThanOrEqual(1e-9);
	expect(result.ackMs).toHaveLength(8);
	for (const file of input.files)
		expect(readFileSync(file).equals(readFileSync(source))).toBe(true);
	expect(JSON.stringify(result)).not.toMatch(
		/cash|portfolio|pockets|sqlite\/|SOL-USD/,
	);
}, 120000);
it.each([
	["missing alarm", "DELETE FROM _cf_METADATA WHERE key=1", "UNVERIFIED"],
	["no alarm metadata", "DROP TABLE _cf_METADATA", "UNVERIFIED"],
	["alarm pending", "UPDATE _cf_METADATA SET value=1 WHERE key=1", "MISMATCH"],
	[
		"not SQL NULL",
		"UPDATE _cf_METADATA SET value='null' WHERE key=1",
		"MISMATCH",
	],
	["no CLOSED", "DELETE FROM qualification WHERE id=22", "UNVERIFIED"],
	["gap", "DELETE FROM qualification WHERE id=5", "MISMATCH"],
	["no journal", "DROP TABLE qualification", "UNVERIFIED"],
	[
		"unbound column",
		"ALTER TABLE qualification ADD COLUMN veto INTEGER DEFAULT 1",
		"MISMATCH",
	],
	[
		"view replacing stored journal",
		"ALTER TABLE qualification RENAME TO original; CREATE VIEW qualification AS SELECT * FROM original",
		"MISMATCH",
	],
	[
		"non-canonical event",
		"UPDATE qualification SET event=event||' ' WHERE id=1",
		"MISMATCH",
	],
	[
		"NUL smuggling",
		"UPDATE qualification SET payload=payload||char(0) WHERE id=2",
		"MISMATCH",
	],
	[
		"wrong root",
		"UPDATE qualification SET root=lower(hex(zeroblob(32))) WHERE id=22",
		"MISMATCH",
	],
	[
		"checkpoint substitution",
		`UPDATE qualification SET event=json_set(event,'$.root',lower(hex(zeroblob(32)))) WHERE id=12`,
		"MISMATCH",
	],
	[
		"unconfirmed sale",
		`UPDATE qualification SET payload='null' WHERE id=16`,
		"MISMATCH",
	],
])("V3: %s in both exports", async (_, sql, verdict) => {
	expect(await auditQualification(pair((db) => db.exec(sql)))).toEqual({
		verdict,
	});
});
it("V3: a corrupt SQLite file is a contradiction even when both downloads agree", async () => {
	const input = pair();
	for (const path of input.files) writeFileSync(path, "invalid sqlite bytes");
	expect(await auditQualification(input)).toEqual({ verdict: "MISMATCH" });
});
it("V3: requires two distinct private files and independently supplied identity", async () => {
	const input = pair(),
		[a, b] = input.files;
	for (const options of [
		{},
		{ files: [a] },
		{ files: [a, a] },
		{ files: [a, join(dir, "absent")] },
	])
		expect(
			await auditQualification({
				...input,
				...options,
				version: options.files ? version : undefined,
			}),
		).toEqual({ verdict: "UNVERIFIED" });
	for (const patch of [
		{ version: "4c542f10-454b-4b24-a687-88c7cecb62da" },
		{ probeAt: probeAt + 60000 },
	])
		expect(await auditQualification({ ...input, ...patch })).toEqual({
			verdict: "MISMATCH",
		});
	const alias = join(dir, "alias");
	symlinkSync(b, alias);
	expect(await auditQualification({ ...input, files: [a, alias] })).toEqual({
		verdict: "MISMATCH",
	});
	chmodSync(b, 0o644);
	expect(await auditQualification(input)).toEqual({ verdict: "MISMATCH" });
	chmodSync(b, 0o600);
	writeFileSync(`${b}-wal`, "");
	expect(await auditQualification(input)).toEqual({ verdict: "MISMATCH" });
});
it("V3: contradicting terminal roots and a valid supervisor veto cannot be promoted", async () => {
	const other = structuredClone(rows);
	other.at(-1).event.at++;
	const alternate = pair(change(other));
	expect(replayQualification(other).state.code).toBe("RECORDED");
	expect(
		await auditQualification({
			...alternate,
			files: [source, alternate.files[1]],
		}),
	).toEqual({ verdict: "MISMATCH" });
	const veto = structuredClone(rows.slice(0, 20));
	veto.push({
		event: { type: "WATCH_LOST", at: veto.at(-1).event.at },
		payload: null,
	});
	const stopped = pair(change(veto));
	expect(replayQualification(veto).state.phase).toBe("halted");
	expect(await auditQualification(stopped)).toEqual({ verdict: "MISMATCH" });
});
it("V3: rejects rehashed changes to C3 decisions even with an unchanged book and a valid chain", async () => {
	const forged = structuredClone(rows);
	const [candidate, ack, publish, last] = forged.slice(16, 20);
	ack.payload.result.decisions[0].fabricated = true;
	ack.payload = reply(candidate.payload, ack.payload.result);
	ack.event.responseHash = ack.payload.digest;
	publish.payload.data = digest(ack.payload.result);
	const { digest: _, ...frame } = publish.payload;
	publish.payload.digest =
		publish.event.requestHash =
		last.event.requestHash =
			digest(frame);
	last.payload = reply(publish.payload, last.payload.result);
	last.event.responseHash = last.payload.digest;
	const input = pair(change(forged));
	expect(replayQualification(forged).state.code).toBe("RECORDED");
	expect(await auditQualification(input)).toEqual({ verdict: "MISMATCH" });
}, 120000);
it("V3: settlement independently rejects a changed second bid, double fees and C3 reopening", () => {
	const steps = [4, 8, 17].map((i) => rows[i].payload.result),
		hit = rows[14].payload.data,
		sale = rows[15].payload.result;
	const args = [steps, hit, sale];
	expect(
		checkQualificationSettlement(...args).absoluteErrorUsd,
	).toBeLessThanOrEqual(1e-9);
	for (const alter of [
		([, q]) => {
			q.raw.levels[0][1].px = "1";
		},
		([, , s]) => {
			s.fill.fee *= 2;
		},
		([c]) => {
			c[2].book.pockets["SOL-USD"].portfolio.positionQuantity = 1;
		},
	]) {
		const changed = structuredClone(args);
		alter(changed);
		expect(() => checkQualificationSettlement(...changed)).toThrow("MISMATCH");
	}
});
