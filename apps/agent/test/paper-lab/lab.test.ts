import { paperAbcFixture } from "@dodash/models";
import { expect, it } from "vitest";
import { createSqliteStorage } from "../sqlite-storage.js";
import { authorized } from "./access.js";
import { openJournal } from "./journal.js";
import { calendars, verifySqlite } from "./probes.js";

it("V1 rejects missing, invalid, expired or overlong credentials and external inputs", async () => {
	const now = Date.UTC(2026, 11, 19),
		token = "c".repeat(64);
	const post = (path = "/verify", body?: string) =>
		new Request("https://example.org" + path, {
			method: "POST",
			headers: { authorization: `Bearer ${token}` },
			...(body !== undefined ? { body } : {}),
		});
	const good = `${now + 3600000}:${token}`;
	expect(await authorized(post(), good, now)).toBe(true);
	const empty = post("/verify", "");
	expect(empty.body).not.toBeNull();
	expect(await authorized(empty, good, now)).toBe(true);
	for (const secret of [
		undefined,
		`${now}:${token}`,
		`${now + 3600001}:${token}`,
		good.replaceAll("c", "d"),
	])
		expect(await authorized(post(), secret, now)).toBe(false);
	for (const request of [
		post("/verify?t=1"),
		post("/verify", "x"),
		post("/"),
		new Request("https://example.org/verify", { method: "POST" }),
	])
		expect(await authorized(request, good, now)).toBe(false);
});
it("V2 schedules both windows in isolation with one successful capture", async () => {
	expect(await calendars()).toEqual(
		["BREAKOUT", "ABC"].map((study) => ({ study, attempts: 2, archives: 1 })),
	);
});
it("V3 durable restart, rollback, duplicate and unknown commit use SQLite", () => {
	const { storage } = createSqliteStorage();
	expect(verifySqlite(storage)).toEqual({
		previousBatches: 0,
		batches: 2,
		arms: 3,
		decisions: 24,
	});
	expect(verifySqlite(storage).previousBatches).toBe(2);
});
it("V3 rejects incomplete or stale batches and detects missing operations on restart", () => {
	const { storage, db } = createSqliteStorage();
	const { preflight, batch, next } = paperAbcFixture();
	const journal = openJournal(storage, preflight);
	expect(() =>
		journal.commit({ ...batch, receipts: batch.receipts.slice(1) }),
	).toThrow("NOT_READY");
	expect(() => journal.commit(next)).toThrow("STALE");
	journal.commit(batch);
	expect(() => journal.commit(batch)).toThrow("STALE");
	db.exec("DELETE FROM operations WHERE arm='A'");
	expect(() => journal.read()).toThrow("CONFLICT");
});
