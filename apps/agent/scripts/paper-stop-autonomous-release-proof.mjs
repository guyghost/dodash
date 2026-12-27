import { hash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import {
	autonomousReleaseRemoteHash as pin,
	resolveStopMarketClockRemoteAudit,
} from "@dodash/models";
import {
	replayClockRemote,
	requireCheckpointTarget,
} from "../test/stop-container/clock-remote-audit.mjs";
import { readClockRemoteSnapshot } from "../test/stop-container/clock-remote-export.mjs";

const reportPath = fileURLToPath(
	new URL(
		"../../../docs/operations/evidence-paper-stop-market-clock-remote-checkpoint-2026-12-26.json",
		import.meta.url,
	),
);
const profile = "clock-remote-checkpoint";
const sha = (bytes) => hash("sha256", bytes, "hex");
const verified = new WeakSet();
// A deserialized report or caller-supplied MATCH is not a qualification.
export function isAutonomousReleaseProof(value) {
	return verified.has(value);
}
function check(value) {
	if (!value) throw Error("MISMATCH");
}
function file(path, limit, privateFile = true) {
	const info = lstatSync(path, { bigint: true });
	check(info.isFile() && info.size > 0 && info.size <= limit);
	if (privateFile) check(info.nlink === 1n && (info.mode & 0o777n) === 0o600n);
	return info;
}
// This checks consistency with the two recorded acquisitions, not provenance
// from timestamps alone. Keep nanosecond precision at both exclusive cutoffs.
function snapshot(path, summary, start, end) {
	const info = file(path, summary.sqliteBytes);
	const { birthtimeNs, mtimeNs } = info;
	if (![birthtimeNs, mtimeNs].every((t) => typeof t === "bigint" && t > 0n))
		throw Error("UNVERIFIED");
	check(
		BigInt(start) * 1000000n <= birthtimeNs &&
			birthtimeNs <= mtimeNs &&
			mtimeNs < BigInt(end) * 1000000n,
	);
	check(
		Number(info.size) === summary.sqliteBytes &&
			sha(readFileSync(path)) === summary.sqliteSha256,
	);
	return {
		dev: info.dev,
		ino: info.ino,
		birthtimeNs,
		mtimeNs,
		ctime: info.ctimeNs,
	};
}
function readTarget(path, s) {
	file(path, 1024);
	const t = JSON.parse(readFileSync(path, "utf8"));
	check(
		same(t, {
			at: s.cronAt,
			image: s.imageDigest,
			version: t.version,
			firstAt: s.monitor.firstReadAt,
			secondAt: s.monitor.secondReadAt,
			stoppedAt: s.monitor.stopObservedAt,
		}),
	);
	return t;
}
function chain(dir) {
	const url = pathToFileURL(join(dir, "relay.sqlite"));
	const db = new DatabaseSync(`${url.href}?immutable=1&mode=ro`, {
		readOnly: true,
	});
	try {
		return {
			...db
				.prepare("SELECT seq,digest FROM market_relay_head WHERE singleton=1")
				.get(),
		};
	} finally {
		db.close();
	}
}
function compare(s, target, dir, result) {
	const { first, second, proof, clock, checkpoint: c, alarmCleared } = result;
	const { frames, seal, state, runtime } = proof;
	const { at } = target;
	for (const read of [first, second]) {
		requireCheckpointTarget(target, read.state);
		check(
			read.state.status === "ended" &&
				read.state.code === "RECORDED" &&
				read.hash === s.exportHash &&
				read.root === s.storage.root &&
				read.pages === s.pages &&
				read.bytes === s.usefulBytes &&
				read.state.digest === s.sealHash &&
				read.state.startedAt === at + s.startOffsetMs &&
				read.state.lastAt === at + s.control.at(-1).offsetMs,
		);
	}
	const { ack2, open, checkpoint, ack248, freeze, caughtUp, ack249 } =
		s.checkpoint.offsetFromCronMs;
	check(
		same(
			[
				c.prefix.ackAt,
				c.openedAt,
				c.checkpointAt,
				c.frozen.ackAt,
				c.freezeAt,
				c.checkedAt,
				c.verifiedAt,
			].map((time) => time - at),
			[ack2, open, checkpoint, ack248, freeze, caughtUp, ack249],
		),
	);
	check(
		c.frozen.bookHash === s.finalBookHash &&
			c.verifiedDigest === frames.at(-1).digest &&
			Buffer.byteLength(JSON.stringify(c)) === s.checkpoint.witnessBytes,
	);
	check(
		runtime.node === s.node &&
			proof.session === "P2.1x-v1" &&
			state.mode === s.mode &&
			seal.digest === s.sealHash &&
			frames[1].data.event.traceHash === s.prefixHash &&
			seal.data.acks.length === s.acks &&
			seal.data.acks.reduce((a, b) => a + b, 0) === s.totalAckMs,
	);
	check(same(chain(dir), { seq: s.rows, digest: s.chainHash }));
	const { productId, side, quantity, price, fee } =
		frames[s.saleSeq - 1].data.event.fill;
	const sale =
		s.sale &&
		s.decimal === "MATCH" &&
		state.saleSeq === s.saleSeq &&
		state.relay.rejected &&
		same({ productId, side, quantity, price, fee }, s.saleSummary) &&
		Object.values(state.relay.book.exposure).every(
			(v) => v === s.exposureAfter,
		) &&
		clock.sales.length === s.settlements &&
		clock.sales[0].receivedMs === s.saleOffsetMs &&
		clock.sales[0].committedMs === s.saleCommitOffsetMs;
	const chronology =
		s.chronology &&
		clock.reservations === s.observations &&
		clock.observations === s.observations &&
		clock.maxSendLagMs === s.maxSendLagMs &&
		clock.maxReceiveLagMs === s.maxReceiveLagMs &&
		same(clock.columns, s.columns) &&
		sha(JSON.stringify(clock.slots)) === s.slotTableSha256 &&
		clock.closes.length === s.publications &&
		clock.closes.every(
			(close, i) => close.publishedMs === s.jobs[i].publishAfterCloseMs,
		);
	const replay =
		clock.code === s.clock &&
		clock.mode === s.mode &&
		clock.relay === s.relay &&
		clock.journalHash === s.journalHash &&
		clock.traceHash === s.traceHash &&
		clock.verified === s.finalBookHash;
	// The pinned independent audit is the source of the post-rollback finding;
	// neither an economic replay nor a local boolean can observe remote dormancy.
	return resolveStopMarketClockRemoteAudit(
		{
			first,
			second,
			sale,
			chronology,
			replay,
			dormant: s.dormant,
			checkpoint: s.checkpoint.manifestLinked,
			alarmCleared,
		},
		profile,
	);
}

export async function verifyAutonomousReleaseProof(input) {
	try {
		const { first, second, target, dir, summary = reportPath } = input ?? {};
		if (
			![first, second, target, dir, summary].every(
				(p) => typeof p === "string" && p.length > 0,
			) ||
			existsSync(dir)
		)
			throw Error("UNVERIFIED");
		file(summary, 64 * 1024, false);
		const bytes = readFileSync(summary),
			remoteHash = sha(bytes);
		check(remoteHash === pin);
		const s = JSON.parse(bytes.toString("utf8"));
		check(
			s.protocol === "P2.1y2" &&
				s.profile === profile &&
				s.cronAt === 1798302060000 &&
				s.verdict === "MATCH" &&
				s.audit === "PASS" &&
				s.identicalReads === 2,
		);
		const expected = readTarget(target, s);
		const { firstAt, secondAt } = expected;
		const readFirst = () => snapshot(first, s, firstAt, secondAt);
		const readSecond = () => snapshot(second, s, secondAt, secondAt + 10000);
		const a = readFirst(),
			b = readSecond();
		check(a.dev !== b.dev || a.ino !== b.ino);
		const left = await readClockRemoteSnapshot(first, profile),
			right = await readClockRemoteSnapshot(second, profile);
		const result = await replayClockRemote(left, right, dir, profile, expected);
		const verdict = compare(s, expected, dir, result);
		check(
			same(a, readFirst()) &&
				same(b, readSecond()) &&
				same(expected, readTarget(target, s)),
		);
		if (verdict !== "MATCH") throw Error(verdict);
		const qualification = Object.freeze({
			origin: "PRIVATE_REPLAY",
			verdict,
			remoteHash,
			profile,
			cronAt: s.cronAt,
			exportHash: s.exportHash,
			sqliteSha256: s.sqliteSha256,
			root: s.storage.root,
			sealHash: s.sealHash,
			finalBookHash: s.finalBookHash,
			firstReadAt: expected.firstAt,
			secondReadAt: expected.secondAt,
		});
		verified.add(qualification);
		return qualification;
	} catch (error) {
		const absent = ["ENOENT", "EACCES", "ENOTDIR", "UNVERIFIED"].includes(
			error.code ?? error.message,
		);
		return Object.freeze({
			verdict: absent ? "BLOCKED" : "MISMATCH",
			remoteHash: null,
		});
	}
}
