import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { STOP_ROLLOVER_HASH } from "@dodash/models";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openStopRollover } from "./rollover-store.mjs";

let root, path, store, sql;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "rollover-"));
	path = join(root, "journal.sqlite");
	store = openStopRollover(path);
	sql = new DatabaseSync(path);
});
afterEach(() => {
	sql.close();
	store.close();
	rmSync(root, { recursive: true, force: true });
});
function step(id = "both", previous, tag = "é") {
	const revision = (previous?.revision ?? 16) + 1;
	const parent = previous?.hash ?? STOP_ROLLOVER_HASH[id];
	const snapshot = JSON.stringify({ revision, tag });
	const hash = createHash("sha256").update(snapshot).digest("hex");
	return {
		id,
		revision,
		parent,
		hash,
		snapshot,
		operations: [{ productId: "XRP-USD", revision }],
	};
}
const first = step();
const next = step("both", first);

it("pins each branch to revision 16 and refuses shallow despite identical source bytes to xrp", () => {
	expect(STOP_ROLLOVER_HASH.xrp).toBe(STOP_ROLLOVER_HASH.shallow);
	for (const id of ["control", "eth", "xrp", "both"]) {
		const record = step(id);
		expect(store.append({ ...record, parent: "0".repeat(64) })).toBe(
			"CONFLICT",
		);
		expect(store.append(record)).toBe("APPLIED");
		expect(store.readAll(id)).toEqual([record]);
		if (id !== "both") expect(store.append(step(id, record))).toBe("CONFLICT");
	}
	expect(store.append(step("shallow"))).toBe("CONFLICT");
	expect(store.readAll("shallow")).toEqual([]);
});

it("restores a contiguous journal over both midnights, duplicates old revisions and stops at 445", () => {
	const records = [];
	for (let revision = 17; revision <= 445; revision++) {
		const record = step("both", records.at(-1));
		expect(store.append(record)).toBe("APPLIED");
		records.push(record);
	}
	store.close();
	store = openStopRollover(path);
	expect(store.readAll("both")).toEqual(records);
	expect(store.append(first)).toBe("DUPLICATE");
	expect(store.append(records.at(-1))).toBe("DUPLICATE");
	expect(store.append(step("both", records.at(-1)))).toBe("CONFLICT");
}, 30000);

it("serializes competing connections, rejects forks and accepts a subsequent connected step", () => {
	const other = openStopRollover(path);
	try {
		expect(other.readAll("both")).toEqual([]);
		expect(store.append(first)).toBe("APPLIED");
		expect(other.append(step("both", undefined, "fork"))).toBe("CONFLICT");
		expect(other.append(first)).toBe("DUPLICATE");
		expect(other.append({ ...first, parent: {} })).toBe("CONFLICT");
		expect(other.append({ ...first, operations: [] })).toBe("CONFLICT");
		expect(other.append(next)).toBe("APPLIED");
		expect(store.append(next)).toBe("DUPLICATE");
		expect(store.readAll("both")).toEqual([first, next]);
		expect(() =>
			sql.exec("INSERT INTO rollover_journal SELECT * FROM rollover_journal"),
		).toThrow(/UNIQUE/);
	} finally {
		other.close();
	}
});

it("rejects holes, wrong parents, malformed snapshots and lossy operations without allocating a row", () => {
	for (const input of [
		null,
		next,
		{ ...first, id: "unknown" },
		{ ...first, hash: next.hash },
		{ ...first, snapshot: "wrong" },
		{ ...first, operations: null },
		{ ...first, operations: [Infinity] },
		{ ...first, operations: [undefined] },
		{ ...first, other: true },
	])
		expect(store.append(input)).toBe("CONFLICT");
	expect(store.readAll("both")).toEqual([]);
	expect(store.append(first)).toBe("APPLIED");
	expect(store.append({ ...next, parent: first.parent })).toBe("CONFLICT");
	expect(store.readAll("both")).toEqual([first]);
});

it.each(["RAISE(ABORT,'interrupted')", "RAISE(IGNORE)"])(
	"rolls back the inserted row if head publication fails with %s",
	(fault) => {
		store.append(first);
		sql.exec(
			`CREATE TRIGGER stop BEFORE UPDATE ON rollover_head BEGIN SELECT ${fault}; END`,
		);
		expect(() => store.append(next)).toThrow();
		expect(store.readAll("both")).toEqual([first]);
		sql.exec("DROP TRIGGER stop");
		expect(store.append(next)).toBe("APPLIED");
	},
);

it.each([
	["gap", "DELETE FROM rollover_journal WHERE revision=17"],
	["tail", "DELETE FROM rollover_journal WHERE revision=18"],
	["snapshot", "UPDATE rollover_journal SET snapshot=x'00' WHERE revision=17"],
	["hash", "UPDATE rollover_journal SET hash='bad' WHERE revision=17"],
	["parent", "UPDATE rollover_journal SET parent='bad' WHERE revision=17"],
	[
		"operations",
		"UPDATE rollover_journal SET operations='[]' WHERE revision=17",
	],
	[
		"truncated operations",
		"UPDATE rollover_journal SET operations=operations||char(0) WHERE revision=17",
	],
	["digest", "UPDATE rollover_journal SET digest='bad' WHERE revision=17"],
	["head", "UPDATE rollover_head SET revision=16 WHERE id='both'"],
	["head digest", "UPDATE rollover_head SET digest='bad' WHERE id='both'"],
])(
	"fails closed on %s corruption even before a different row is appended",
	(_, change) => {
		store.append(first);
		store.append(next);
		sql.exec(change);
		expect(() => store.readAll("both")).toThrow();
		expect(() => store.append(step("both", next))).toThrow();
		expect(() => openStopRollover(path)).toThrow();
	},
);

it("leaves a foreign database untouched", () => {
	const foreign = join(root, "source.sqlite");
	writeFileSync(foreign, "existing");
	expect(() => openStopRollover(foreign)).toThrow();
	expect(readFileSync(foreign, "utf8")).toBe("existing");
});
