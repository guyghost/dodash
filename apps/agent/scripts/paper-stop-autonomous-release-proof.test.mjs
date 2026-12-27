import {
	copyFileSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it, vi } from "vitest";
import { replayClockRemote } from "../test/stop-container/clock-remote-audit.mjs";
import { readClockRemoteSnapshot } from "../test/stop-container/clock-remote-export.mjs";
import { makeRemoteCheckpoint } from "../test/stop-container/clock-remote-witness.mjs";
import {
	isAutonomousReleaseProof,
	verifyAutonomousReleaseProof as verify,
} from "./paper-stop-autonomous-release-proof.mjs";

// Only the two private inputs and the cold verifier are doubled. The published
// summary bytes, target checks, local chain comparison and remote reducer are real.
const times = new Map();
vi.mock("node:fs", async (load) => {
	const real = await load();
	return {
		...real,
		lstatSync(path, opts) {
			const stat = real.lstatSync(path, opts);
			return opts?.bigint ? Object.assign(stat, times.get(path)) : stat;
		},
	};
});
vi.mock("node:crypto", async (load) => {
	const real = await load();
	return {
		...real,
		hash(algorithm, data, format) {
			if (
				Buffer.isBuffer(data) &&
				data.length === s.sqliteBytes &&
				data.equals(dummy)
			)
				return s.sqliteSha256;
			if (data === JSON.stringify(slots)) return s.slotTableSha256;
			return real.hash(algorithm, data, format);
		},
	};
});
vi.mock("../test/stop-container/clock-remote-export.mjs", () => ({
	readClockRemoteSnapshot: vi.fn(async (path) => ({ path })),
}));
vi.mock("../test/stop-container/clock-remote-audit.mjs", async (load) => ({
	...(await load()),
	replayClockRemote: vi.fn(),
}));
const root = mkdtempSync(join(tmpdir(), "release-proof-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const raw = readFileSync(
	new URL(
		"../../../docs/operations/evidence-paper-stop-market-clock-remote-checkpoint-2026-12-26.json",
		import.meta.url,
	),
);
const s = JSON.parse(raw),
	dummy = Buffer.alloc(s.sqliteBytes, 42),
	slots = Array.from({ length: 120 }, (_, i) => [i]);
const version = "7eace62d-552f-4fb9-8cfe-7c0ffc157815",
	bootId = "69d1019f-da78-423d-90ba-41f376cd7928";
const at = s.cronAt,
	target = {
		at,
		version,
		image: s.imageDigest,
		firstAt: s.monitor.firstReadAt,
		secondAt: s.monitor.secondReadAt,
		stoppedAt: s.monitor.stopObservedAt,
	};
function write(path, body) {
	writeFileSync(path, body, { mode: 0o600 });
	return path;
}
function fixture(change = () => {}) {
	const base = mkdtempSync(join(root, "case-"));
	const args = {
		target: write(join(base, "target"), JSON.stringify(target)),
		dir: join(base, "output"),
		first: write(join(base, "first"), dummy),
		second: write(join(base, "second"), dummy),
	};
	for (const [path, start] of [
		[args.first, target.firstAt],
		[args.second, target.secondAt],
	]) {
		const birthtimeNs = BigInt(start) * 1000000n;
		times.set(path, { birthtimeNs, mtimeNs: birthtimeNs + 100n });
	}
	replayClockRemote.mockImplementation(async (a, b, dir, profile, expected) => {
		expect(a).not.toEqual(b);
		expect(profile).toBe(s.profile);
		expect(expected).toEqual(target);
		mkdirSync(dir);
		const db = new DatabaseSync(join(dir, "relay.sqlite"));
		db.exec("CREATE TABLE market_relay_head(singleton,seq,digest)");
		db.prepare("INSERT INTO market_relay_head VALUES(1,?,?)").run(
			s.rows,
			s.chainHash,
		);
		db.close();
		const state = {
			object: "P2.1y2-v1",
			mode: profile,
			status: "ended",
			code: "RECORDED",
			at,
			version,
			image: s.imageDigest,
			bootId,
			startedAt: at + s.startOffsetMs,
			lastAt: at + s.control.at(-1).offsetMs,
			scheduledTime: at + s.scheduledOffsetMs,
			digest: s.sealHash,
		};
		const first = {
			state,
			hash: s.exportHash,
			root: s.storage.root,
			pages: s.pages,
			bytes: s.usefulBytes,
		};
		const session = "P2.1x-v1";
		const frames = Array.from({ length: s.acks }, (_, i) => ({
			seq: i + 1,
			digest: "a".repeat(64),
			session,
			data: {
				event: {
					step: { book: {} },
					traceHash: s.prefixHash,
					hash: s.finalBookHash,
				},
			},
		}));
		frames[s.saleSeq - 1].data.event.fill = { ...s.saleSummary };
		const t = s.checkpoint.offsetFromCronMs;
		const checkpoint = makeRemoteCheckpoint(state, frames, {
			openedAt: at + t.open,
			startAckAt: at + t.ack2,
			checkpointAt: at + t.checkpoint,
			publishAckAt: at + t.ack248,
			freezeAt: at + t.freeze,
			checkedAt: at + t.caughtUp,
			verifiedAt: at + t.ack249,
		});
		const proof = {
			session,
			frames,
			runtime: { node: s.node },
			state: {
				mode: s.mode,
				saleSeq: s.saleSeq,
				relay: { rejected: true, book: { exposure: { SOL: 0 } } },
			},
			seal: {
				digest: s.sealHash,
				data: { acks: [s.totalAckMs, ...Array(s.acks - 1).fill(0)] },
			},
		};
		const clock = {
			node: "22.23.1",
			mode: s.mode,
			code: s.clock,
			relay: s.relay,
			journalHash: s.journalHash,
			traceHash: s.traceHash,
			verified: s.finalBookHash,
			observations: s.observations,
			reservations: s.observations,
			maxSendLagMs: s.maxSendLagMs,
			maxReceiveLagMs: s.maxReceiveLagMs,
			columns: s.columns,
			slots,
			sales: [
				{ receivedMs: s.saleOffsetMs, committedMs: s.saleCommitOffsetMs },
			],
			closes: s.jobs.map((job) => ({ publishedMs: job.publishAfterCloseMs })),
		};
		const result = {
			first,
			second: structuredClone(first),
			alarmCleared: true,
			checkpoint,
			proof,
			clock,
		};
		change(result);
		return result;
	});
	return args;
}
it.each(["first", "second"])(
	"V1: checks both %s timestamps within the exact half-open acquisition window",
	async (key) => {
		const p = fixture(),
			path = p[key];
		const start =
			BigInt(key === "first" ? target.firstAt : target.secondAt) * 1000000n;
		const end =
			BigInt(key === "first" ? target.secondAt : target.secondAt + 10000) *
			1000000n;
		readClockRemoteSnapshot.mockClear();
		for (const [birthtimeNs, mtimeNs] of [
			[start - 1n, start],
			[start, end],
			[end, end],
			[start + 1n, start],
		]) {
			times.set(path, { birthtimeNs, mtimeNs });
			expect((await verify(p)).verdict).toBe("MISMATCH");
		}
		for (const [birthtimeNs, mtimeNs] of [
			[undefined, start],
			[start, undefined],
			[0n, start],
			[start, 0n],
		]) {
			times.set(path, { birthtimeNs, mtimeNs });
			expect((await verify(p)).verdict).toBe("BLOCKED");
		}
		expect(readClockRemoteSnapshot).not.toHaveBeenCalled();
		times.set(path, { birthtimeNs: start, mtimeNs: end - 1n });
		expect((await verify(p)).verdict).toBe("MATCH");
	},
);
it("V1: rejects a byte-identical new-inode copy, even with preserved modification time", async () => {
	const p = fixture();
	const copy = join(root, "new-inode-copy");
	copyFileSync(p.second, copy);
	expect(lstatSync(copy).ino).not.toBe(lstatSync(p.second).ino);
	expect(readFileSync(copy).equals(readFileSync(p.second))).toBe(true);
	times.set(copy, {
		...times.get(p.second),
		birthtimeNs: BigInt(target.secondAt + 10001) * 1000000n,
	});
	readClockRemoteSnapshot.mockClear();
	expect((await verify({ ...p, second: copy })).verdict).toBe("MISMATCH");
	expect(
		(await verify({ ...p, first: p.second, second: p.first })).verdict,
	).toBe("MISMATCH");
	expect(readClockRemoteSnapshot).not.toHaveBeenCalled();
});
it("V1: rechecks original file birthtime after cold replay even within its window", async () => {
	const p = fixture(() => {
		times.get(p.first).birthtimeNs += 1n;
	});
	expect((await verify(p)).verdict).toBe("MISMATCH");
});
it("V1: cold replay bound to independent audit, not the local Node patch version or caller verdict", async () => {
	const p = await verify(fixture());
	expect(p).toMatchObject({
		origin: "PRIVATE_REPLAY",
		verdict: "MATCH",
		finalBookHash: s.finalBookHash,
		root: s.storage.root,
		exportHash: s.exportHash,
	});
	expect(p.remoteHash).not.toBe(p.exportHash);
	expect(isAutonomousReleaseProof(p)).toBe(true);
	expect(isAutonomousReleaseProof({ ...p })).toBe(false);
	expect(Object.isFrozen(p)).toBe(true);
});
it.each([
	[
		"target version",
		(r) => {
			r.first.state.version = bootId;
		},
	],
	[
		"export vs root",
		(r) => {
			r.first.root = s.exportHash;
		},
	],
	[
		"veto",
		(r) => {
			r.first.state.status = "halted";
			r.second.state.status = "halted";
		},
	],
	[
		"alarm",
		(r) => {
			r.alarmCleared = false;
		},
	],
	[
		"checkpoint",
		(r) => {
			r.checkpoint.frozen.ackAt--;
		},
	],
	[
		"sale",
		(r) => {
			r.proof.frames[s.saleSeq - 1].data.event.fill.price++;
		},
	],
	[
		"chronology",
		(r) => {
			r.clock.slots = [];
		},
	],
	[
		"cold book",
		(r) => {
			r.clock.verified = s.sealHash;
		},
	],
	[
		"remote runtime",
		(r) => {
			r.proof.runtime.node = "22.23.1";
		},
	],
])("V1: rejects substituted %s", async (_, change) => {
	expect(await verify(fixture(change))).toEqual({
		verdict: "MISMATCH",
		remoteHash: null,
	});
});
it("V1: report alone, absent database, changed bytes, alias or substituted acquisition never qualify", async () => {
	readClockRemoteSnapshot.mockClear();
	const p = fixture();
	const alt = join(root, "second-link");
	symlinkSync(p.second, alt);
	for (const input of [{}, { ...p, first: join(root, "missing") }])
		expect(await verify(input)).toEqual({
			verdict: "BLOCKED",
			remoteHash: null,
		});
	for (const input of [
		{ ...p, first: p.second },
		{ ...p, second: alt },
		{ ...p, summary: write(join(root, "report"), `${raw} `) },
		{
			...p,
			target: write(
				join(root, "foreign"),
				JSON.stringify({ ...target, firstAt: target.firstAt - 1 }),
			),
		},
		{ ...p, first: write(join(root, "other"), Buffer.alloc(s.sqliteBytes)) },
	])
		expect(await verify(input)).toEqual({
			verdict: "MISMATCH",
			remoteHash: null,
		});
	linkSync(p.first, join(root, "alias"));
	expect(await verify(p)).toEqual({ verdict: "MISMATCH", remoteHash: null });
	expect(readClockRemoteSnapshot).not.toHaveBeenCalled();
});
