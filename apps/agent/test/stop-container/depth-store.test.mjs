import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initialStopDepthSettlement } from "@dodash/models";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { settleDepthEvents } from "../../../../packages/backtest/src/depth-settlement.ts";
import { depthObservations } from "./depth-fixture.mjs";
import { depthStep } from "./depth-step.mjs";
import { openDepthStore } from "./depth-store.mjs";
import { createSettlementFixture } from "./settlement-fixture.mjs";

const root = mkdtempSync(join(tmpdir(), "depth-store-"));
let both, thin;
beforeAll(async () => {
	const { raw15 } = createSettlementFixture(root);
	async function trial(id) {
		const events = depthObservations(raw15, id);
		return { id, raw15, events, ...(await settleDepthEvents(raw15, events)) };
	}
	both = await trial("both");
	thin = await trial("thin");
}, 300000);
afterAll(() => rmSync(root, { recursive: true, force: true }));
function fixture() {
	const file = join(mkdtempSync(join(root, "case-")), "depth.sqlite");
	const handles = [];
	const keep = (h) => {
		handles.push(h);
		return h;
	};
	onTestFinished(() => {
		for (const h of handles) h.close();
	});
	const store = keep(openDepthStore(file));
	const sql = keep(new DatabaseSync(file));
	function publish({ id, events }) {
		for (const [seq, event] of events.entries())
			expect(store.append(id, seq, event)).toBe("APPLIED");
	}
	function settle(trial) {
		publish(trial);
		expect(
			store.append(trial.id, trial.events.length, trial.event, trial.book),
		).toBe("APPLIED");
	}
	return {
		file,
		store,
		sql,
		publish,
		settle,
		reopen: () => keep(openDepthStore(file, false)),
	};
}

it("creates exclusively and never repurposes a source database or follows a link", () => {
	const { file } = fixture();
	const missing = `${file}.missing`;
	expect(() => openDepthStore(missing, false)).toThrow();
	expect(existsSync(missing)).toBe(false);
	expect(() => openDepthStore(file)).toThrow();
	symlinkSync(file, missing);
	expect(() => openDepthStore(missing, false)).toThrow();
	const source = `${file}.source`;
	writeFileSync(source, "original");
	expect(() => openDepthStore(source, false)).toThrow();
	expect(readFileSync(source, "utf8")).toBe("original");
});

it("replays a double sale and an independent veto with one committed exit, with aligned full payloads", () => {
	const { settle, store, reopen, sql } = fixture();
	expect(store.read("both")).toEqual({
		seq: 0,
		state: initialStopDepthSettlement(),
		events: [],
		payloads: [],
	});
	settle(both);
	settle(thin);
	const reader = reopen();
	for (const { id, events, event, state, book } of [both, thin]) {
		expect(reader.read(id)).toEqual({
			seq: events.length + 1,
			state,
			events: [...events, event],
			payloads: [...events.map(() => null), book],
		});
		expect(reader.append(id, events.length, event, book)).toBe("DUPLICATE");
		expect(
			reader.append(id, events.length, event, { ...book, revision: 0 }),
		).toBe("CONFLICT");
	}
	expect(
		sql
			.prepare(
				"SELECT trialId,productId FROM depth_exit ORDER BY trialId,productId",
			)
			.all()
			.map((row) => Object.values(row)),
	).toEqual([
		["both", "ETH-USD"],
		["both", "XRP-USD"],
		["thin", "XRP-USD"],
	]);
	expect(() =>
		sql.exec("INSERT INTO depth_exit SELECT * FROM depth_exit"),
	).toThrow(/UNIQUE/);
});

it("restores corrected balances before advancing, then replays both native step payloads", async () => {
	const { settle, reopen } = fixture();
	settle(both);
	const writer = reopen();
	const { seq, events, payloads } = writer.read("both");
	const proof = { raw15: both.raw15, events };
	expect(writer.append("both", seq, { type: "ADVANCE" })).toBe("APPLIED");
	const first = await depthStep(events[0].book, payloads.at(-1), proof, "both");
	const verified = { type: "STEP_VERIFIED", book: first.book };
	expect(
		writer.append("both", seq + 1, verified, { ...first, book: both.book }),
	).toBe("CONFLICT");
	expect(writer.append("both", seq + 1, verified, first)).toBe("APPLIED");
	const second = await depthStep(first.book, first.book, null, "both");
	expect(
		writer.append(
			"both",
			seq + 2,
			{ type: "NEXT_VERIFIED", book: second.book },
			second,
		),
	).toBe("APPLIED");
	const final = reopen().read("both");
	expect(final.state.status).toBe("ended");
	expect(final.payloads.slice(-3)).toEqual([null, first, second]);
	expect(
		writer.append("both", seq + 1, verified, { ...first, decisions: [] }),
	).toBe("CONFLICT");
}, 60000);

it("rejects a stale second writer and reserves one BOOK or MISS per product slot", () => {
	const { store, reopen } = fixture(),
		other = reopen();
	const [publish, book, second] = both.events;
	expect(other.read("both").seq).toBe(0);
	expect(store.append("both", 0, publish)).toBe("APPLIED");
	expect(other.append("both", 0, publish)).toBe("DUPLICATE");
	expect(other.append("both", 0, book)).toBe("CONFLICT");
	expect(other.append("both", 1, book)).toBe("APPLIED");
	const { sentAt, receivedAt, raw, ...identity } = book;
	expect(store.append("both", 2, { ...identity, type: "MISS" })).toBe(
		"CONFLICT",
	);
	expect(store.append("both", 2, { ...book, receivedAt: receivedAt + 1 })).toBe(
		"CONFLICT",
	);
	expect(store.append("both", 2, second)).toBe("APPLIED");
	expect(other.read("both").events).toEqual([publish, book, second]);
});

it("rolls back the full settlement on failure of the second exit and retries from the exact sealed prefix", () => {
	const { store, sql, publish, reopen } = fixture();
	publish(both);
	const before = store.read("both");
	sql.exec(
		`CREATE TRIGGER stop BEFORE INSERT ON depth_exit WHEN (SELECT count(*) FROM depth_exit)=1 BEGIN SELECT RAISE(ABORT,'interrupt'); END`,
	);
	expect(() => store.append("both", before.seq, both.event, both.book)).toThrow(
		/interrupt/,
	);
	expect(sql.prepare("SELECT count(*) n FROM depth_exit").get().n).toBe(0);
	sql.exec("DROP TRIGGER stop");
	const reader = reopen();
	expect(reader.read("both")).toEqual(before);
	expect(reader.append("both", before.seq, both.event, both.book)).toBe(
		"APPLIED",
	);
	expect(store.read("both").state).toEqual(both.state);
});

it("rejects foreign identities, lossy JSON and missing, unexpected or mismatched payloads", () => {
	const { store, publish } = fixture();
	const [first] = both.events;
	for (const [id, event, payload] of [
		["thin", first, null],
		["both", { ...first, publishedAt: NaN }, null],
		["both", first, {}],
		["both", null, null],
	])
		expect(store.append(id, 0, event, payload)).toBe("CONFLICT");
	publish(both);
	expect(store.append("both", both.events.length, both.event)).toBe("CONFLICT");
	expect(
		store.append("both", both.events.length, both.event, {
			...both.book,
			revision: 0,
		}),
	).toBe("CONFLICT");
	const altered = JSON.parse(JSON.stringify(both.book));
	altered.pockets["SOL-USD"].portfolio.cash += 1;
	expect(store.append("both", both.events.length, both.event, altered)).toBe(
		"CONFLICT",
	);
	expect(
		store.append("both", both.events.length, { type: "FAIL", code: "other" }),
	).toBe("CONFLICT");
	expect(store.read("both").seq).toBe(both.events.length);
});

it.each([
	["slot gap", "DELETE FROM depth_journal WHERE seq=2"],
	["event", "UPDATE depth_journal SET event='{}' WHERE seq=2"],
	["state", "UPDATE depth_journal SET state='{}' WHERE seq=2"],
	["NUL", "UPDATE depth_journal SET event=event||char(0) WHERE seq=2"],
	[
		"payload",
		"UPDATE depth_journal SET payload='null' WHERE eventKey='SETTLED'",
	],
	["entry", "UPDATE depth_exit SET enteredAt=enteredAt+1"],
	["fee", "UPDATE depth_exit SET fill='{}'"],
	["missing exit", "DELETE FROM depth_exit"],
	["head", "UPDATE depth_head SET state='{}'"],
	["digest", "UPDATE depth_head SET digest='other'"],
	[
		"trial",
		"DELETE FROM depth_exit;DELETE FROM depth_journal;DELETE FROM depth_head",
	],
])("rejects %s corruption live and on cold open", (_, change) => {
	const { store, sql, reopen, settle } = fixture();
	settle(both);
	sql.exec(change);
	expect(() => store.read("both")).toThrow();
	expect(() => store.append("both", 0, both.events[0])).toThrow();
	expect(reopen).toThrow();
});
