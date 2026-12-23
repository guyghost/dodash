import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { STOP_RESTORE_SNAPSHOTS } from "@dodash/models";
import { beforeAll, expect, it } from "vitest";
import { computeRestoreStep } from "./paper-stop-collector-engine.mjs";
import { syntheticCollectorResponses } from "./paper-stop-collector-fixture.mjs";

const start = Date.UTC(2026, 11, 23, 12, 1);
const digest = (text) => createHash("sha256").update(text).digest("hex");
const entry = join(import.meta.dirname, "../test/stop-container/restore.mjs");
function execute(revision, input) {
	return spawnSync(process.execPath, [entry, `--${revision}`], {
		input,
		encoding: "utf8",
		timeout: 110000,
	});
}
function run(revision, input) {
	const { status, stdout, stderr } = execute(revision, input);
	expect(status).toBe(0);
	expect(stderr).toBe("");
	const { proof, snapshot } = JSON.parse(stdout);
	expect(proof).toMatchObject({
		scenario: "P2.1k",
		revision,
		node: process.version,
		platform: process.platform,
		arch: process.arch,
		steps: revision === 12 ? 12 : 1,
		...STOP_RESTORE_SNAPSHOTS[revision],
	});
	expect(proof.bootId).toMatch(/^[a-f0-9-]{36}$/);
	expect(proof.elapsedMs).toBeGreaterThan(0);
	expect(Buffer.byteLength(snapshot)).toBe(proof.snapshotBytes);
	expect(digest(snapshot)).toBe(proof.snapshotHash);
	const {
		version,
		scenario,
		start: origin,
		revision: r,
		book,
		last,
		history,
	} = JSON.parse(snapshot);
	expect([version, scenario, origin, r]).toEqual([1, "P2.1k", start, revision]);
	expect(book.arm).toBe("C");
	expect(book.revision).toBe(revision);
	expect(digest(JSON.stringify(book))).toBe(proof.fingerprint);
	expect(last.close).toBe(book.closeAt);
	expect(history).toHaveLength(4);
	const raw = syntheticCollectorResponses(revision, start);
	for (const [index, rows] of history.entries()) {
		expect(rows).toHaveLength(200);
		expect(rows.at(-1)).toEqual(raw[index].at(-1));
	}
	return { proof, snapshot };
}
let initial;
beforeAll(() => {
	initial = run(12);
}, 120000);

it("V2: two separate processes retain uninterrupted C parity, 12 steps then only one", () => {
	const { proof: first, snapshot } = initial;
	expect(first.parent).toBeNull();
	expect(first.fingerprint).toBe(
		"7284aa9686519a1b1a1d15b4c24b8e2f544b187153b2aabc019bd531a4f7c021",
	);
	expect(first.positions["SOL-USD"]).toEqual({
		side: "LONG",
		enteredAt: start - 60000,
		quantity: 5.183766069736804,
		stop: 165.1895926307038,
	});
	const { proof: second } = run(13, snapshot);
	expect(second.bootId).not.toBe(first.bootId);
	expect(second.parent).toBe(first.snapshotHash);
	expect(second.fingerprint).toBe(
		"24f03e60c4e15c94cedec4932919617cfd925d2c4988b74f9383d10e7601a7f6",
	);
	expect(Object.values(second.positions)).toEqual([null, null, null, null]);
}, 120000);

it("V2: refuses truncated, oversized, altered or foreign snapshots without bootstrap fallback", async () => {
	const { snapshot } = initial;
	const state = JSON.parse(snapshot);
	state.history[0][0].n++;
	for (const invalid of [
		null,
		snapshot.slice(1),
		" ".repeat(1048577),
		snapshot.replace("P2.1k", "P2.1j"),
		snapshot.replace('"version":1', '"version":2'),
		JSON.stringify(state),
	]) {
		await expect(computeRestoreStep(13, invalid, [])).rejects.toThrow(
			"INVALID_SNAPSHOT",
		);
	}
	await expect(computeRestoreStep(12, snapshot, [])).rejects.toThrow(
		"INVALID_SNAPSHOT",
	);
	const bad = execute(13, `${snapshot}\n`);
	expect(bad.status).toBe(1);
	expect(bad.stdout + bad.stderr).toBe("");
});

it("V2: restored history rejects an edited connector with intact OHLCV", async () => {
	const responses = syntheticCollectorResponses(13, start);
	responses[1][0].n++;
	await expect(
		computeRestoreStep(13, initial.snapshot, responses),
	).rejects.toThrow("INVALID_CONNECTOR");
}, 15000);
