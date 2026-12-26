import { describe, expect, it } from "vitest";
import { run } from "./paper-stop-market-clock-cloud.fixture.js";
import {
	initialStopMarketClockCloud,
	resolveStopMarketClockCloud,
} from "./paper-stop-market-clock-cloud.js";
import {
	at,
	audit,
	checkpointTick,
	probeAt,
	read,
	ready,
	recorded,
	sealed,
	stopped,
	tick,
} from "./paper-stop-market-clock-remote.fixture.js";
import {
	resolveStopMarketClockRemoteTick as admit,
	resolveStopMarketClockRemoteDeadline as deadline,
	initialStopMarketClockRemote as init,
	stopMarketClockRemoteCloud as project,
	resolveStopMarketClockRemote as step,
	resolveStopMarketClockRemoteAudit as verdict,
} from "./paper-stop-market-clock-remote.js";

const reserved = step(init(), tick),
	running = step(reserved, ready),
	closing = step(running, sealed);
describe("P2.1y remote control", () => {
	it("limits PROBE_AT to canonical UTC minutes on 26 and 27 December only", () => {
		const first = Date.UTC(2026, 11, 26),
			end = Date.UTC(2026, 11, 28);
		for (const m of [first, end - 60000])
			expect(admit(String(m), m, m)).toBe("ADMIT");
		for (const invalid of [
			first,
			null,
			"",
			` ${first}`,
			String(first + 1),
			String(first - 60000),
			String(end),
		])
			expect(admit(invalid, first, first)).toBe("INVALID_CONFIG");
		expect(admit(undefined, at, at)).toBe("DISARMED");
	});
	it("admits only M ≤ scheduledTime ≤ now < M+60s", () => {
		for (const scheduled of [at - 1, at + 60000, at + 0.5])
			expect(admit(probeAt, scheduled, at)).toBe("WRONG_TICK");
		for (const now of [at, at + 1.5, at + 60000, Number.NaN])
			expect(admit(probeAt, at + 1, now)).toBe("OUTSIDE_WINDOW");
		expect(admit(probeAt, at + 59999, at + 59999)).toBe("ADMIT");
		expect(step(init(), { ...tick, now: at + 60000 }).status).toBe("idle");
		expect(step(init(), { ...tick, probeAt: undefined }).code).toBe("DISARMED");
	});
	it("pins outer object, mode, version and bare immutable image digest", () => {
		for (const patch of [
			{ object: "P2.1x-v1" },
			{ mode: "WALL" },
			{ version: "latest" },
			{ image: `registry/name@${tick.image}` },
			{ image: "sha256:abc" },
		])
			expect(step(init(), { ...tick, ...patch }).code).toBe("INVALID_CONFIG");
		expect(reserved).toMatchObject({
			status: "reserved",
			image: tick.image,
			version: tick.version,
			at,
		});
	});
	it("ignores a duplicate tick without granting a second runtime", () => {
		for (const s of [reserved, running, closing])
			expect(step(s, { ...tick, version: "other" })).toBe(s);
		expect(step(running, ready).code).toBe("INVALID_PROOF");
		expect(step(reserved, sealed).status).toBe("failed");
	});
	it("rechecks the minute after persistence and measures health from actual start", () => {
		const startedAt = at + 59999;
		expect(deadline(reserved, startedAt)).toBe("OK");
		expect(deadline(reserved, startedAt + 1)).toBe("EXPIRED");
		expect(
			step(reserved, { ...ready, startedAt, now: startedAt + 29999 }).status,
		).toBe("running");
		expect(
			step(reserved, { ...ready, startedAt, now: startedAt + 30000 }).code,
		).toBe("EXPIRED");
		expect(
			step(reserved, { ...ready, startedAt: at + 60000, now: at + 60000 }).code,
		).toBe("EXPIRED");
		expect(step(reserved, { ...ready, startedAt: tick.now - 1 }).code).toBe(
			"INVALID_PROOF",
		);
	});
	it("binds Linux x64 and the pinned image to a single boot UUID", () => {
		for (const patch of [
			{ bootId: "x" },
			{ image: `sha256:${"b".repeat(64)}` },
			{ platform: "darwin" },
			{ arch: "arm64" },
			{ node: "22.23.2" },
			{ now: ready.startedAt - 1 },
		])
			expect(step(reserved, { ...ready, ...patch }).code).toBe("INVALID_PROOF");
	});
	it("uses exclusive work and closure deadlines even if a sync began in time", () => {
		const work = at + 810000,
			close = at + 840000;
		expect(deadline(running, work - 1)).toBe("OK");
		expect(deadline(running, work)).toBe("EXPIRED");
		expect(step(running, { ...sealed, now: work }).code).toBe("EXPIRED");
		const s = step(running, { ...sealed, now: work - 1 });
		expect(s.status).toBe("closing");
		expect(deadline(s, close - 1)).toBe("OK");
		expect(step(s, { ...stopped, now: close - 1 }).code).toBe("RECORDED");
		expect(step(s, { ...stopped, now: close }).code).toBe("EXPIRED");
		expect(deadline(s, s.lastAt - 1)).toBe("EXPIRED");
		expect(deadline(recorded, recorded.lastAt)).toBe("EXPIRED");
	});
	it("keeps the compact cloud binding and rejects a real P2.1x injected replay", () => {
		const trial = run(),
			injected = [...trial.journal, trial.seal].reduce(
				resolveStopMarketClockCloud,
				initialStopMarketClockCloud(),
			);
		expect(injected.status).toBe("sealed");
		const cloud = project(injected);
		expect(cloud.saleSeq).toBe(246);
		expect(JSON.stringify({ ...sealed, cloud }).length).toBeLessThan(400);
		expect(step(running, { ...sealed, cloud }).code).toBe("INVALID_PROOF");
	});
	it("requires the complete synchronized seal with the expected sale and no pending ACK", () => {
		for (const patch of [
			{ session: "other" },
			{ mode: "INJECTED" as const },
			{ bootId: tick.version },
			{ seq: 249 },
			{ saleSeq: 245 },
			{ digest: "" },
			{ code: "READY" as const },
			{
				ack: {
					session: "other",
					seq: 250,
					bootId: ready.bootId,
					digest: sealed.cloud.digest,
				},
			},
		])
			expect(
				step(running, { ...sealed, cloud: { ...sealed.cloud, ...patch } }).code,
			).toBe("INVALID_PROOF");
	});
	it("requires independently confirmed closure and the same terminal digest", () => {
		for (const patch of [
			{ destroyed: false },
			{ alarm: true },
			{ inFlight: true },
		])
			expect(step(closing, { ...stopped, ...patch }).code).toBe(
				"SHUTDOWN_FAILED",
			);
		for (const patch of [
			{ digest: read.root },
			{ bootId: tick.version },
			{ code: "SEALED" as const },
		])
			expect(
				step(closing, { ...stopped, cloud: { ...stopped.cloud, ...patch } })
					.code,
			).toBe("MISMATCH");
		expect(step(running, stopped).code).toBe("INVALID_PROOF");
		expect(recorded.code).toBe("RECORDED");
	});
	it("preserves veto and seal after a lost response or interruption; no rearming", () => {
		for (const terminal of [
			recorded,
			step(closing, { type: "RECOVER" }),
			step(closing, { type: "FAIL", code: "EXPIRED" }),
			step(closing, { type: "HALT" }),
			step(closing, { type: "STOP" }),
		]) {
			expect(terminal.digest).toBe(sealed.cloud.digest);
			for (const e of [stopped, tick, { type: "RESET" } as const])
				expect(step(terminal, e)).toBe(terminal);
		}
		expect(step(reserved, { type: "RECOVER" }).code).toBe("UNCERTAIN");
	});
});
describe("P2.1y2 explicit checkpoint profile", () => {
	const profile = checkpointTick.mode,
		r = step(init(), checkpointTick, profile),
		live = step(r, ready, profile),
		seal = step(live, sealed, profile),
		done = step(seal, stopped, profile);
	const first = { ...read, state: done },
		second = { ...first, state: { ...done } },
		pair = { ...audit, first, second },
		evidence = { ...pair, checkpoint: true, alarmCleared: true };
	it("rejects crossed modes, object names and profile changes after admission", () => {
		expect(step(init(), tick, tick.mode)).toEqual(reserved);
		expect(step(init(), checkpointTick).code).toBe("INVALID_CONFIG");
		for (const event of [
			tick,
			{ ...checkpointTick, object: tick.object },
			{ ...checkpointTick, mode: tick.mode },
		])
			expect(step(init(), event, profile).code).toBe("INVALID_CONFIG");
		expect(step(r, ready).code).toBe("INVALID_CONFIG");
		expect(step(reserved, ready, profile).code).toBe("INVALID_CONFIG");
		expect(step(live, sealed).code).toBe("INVALID_CONFIG");
		expect(step(seal, stopped).code).toBe("INVALID_CONFIG");
		expect(step(live, tick, profile)).toBe(live);
		expect(done).toEqual({
			...recorded,
			object: checkpointTick.object,
			mode: profile,
		});
	});
	it("keeps WALL and the same exclusive start, health, work and shutdown limits", () => {
		expect(
			step(r, { ...ready, now: at + 60000, startedAt: at + 60000 }, profile)
				.code,
		).toBe("EXPIRED");
		expect(
			step(r, { ...ready, now: ready.startedAt + 30000 }, profile).code,
		).toBe("EXPIRED");
		expect(
			step(
				live,
				{ ...sealed, cloud: { ...sealed.cloud, mode: "INJECTED" } },
				profile,
			).code,
		).toBe("INVALID_PROOF");
		expect(step(live, { ...sealed, now: at + 810000 }, profile).code).toBe(
			"EXPIRED",
		);
		expect(step(seal, { ...stopped, now: at + 840000 }, profile).code).toBe(
			"EXPIRED",
		);
		const veto = step(live, { type: "STOP" }, profile);
		expect(step(veto, sealed, profile)).toBe(veto);
	});
	it("never infers the expected profile from an export or promotes the v1 proof", () => {
		expect(verdict(evidence)).toBe("MISMATCH");
		expect(
			verdict({ ...audit, checkpoint: true, alarmCleared: true }, profile),
		).toBe("MISMATCH");
		expect(verdict({ ...audit, checkpoint: false, alarmCleared: false })).toBe(
			"MATCH",
		);
		expect(verdict({ ...evidence, second: read }, profile)).toBe("MISMATCH");
	});
	it("needs both checkpoint and cleared alarm in addition to the complete cold audit", () => {
		expect(verdict(evidence, profile)).toBe("MATCH");
		expect(verdict(pair, profile)).toBe("UNVERIFIED");
		expect(verdict({ ...pair, checkpoint: true }, profile)).toBe("UNVERIFIED");
		expect(verdict({ ...pair, alarmCleared: true }, profile)).toBe(
			"UNVERIFIED",
		);
		for (const key of [
			"checkpoint",
			"alarmCleared",
			"replay",
			"sale",
			"chronology",
			"dormant",
		]) {
			expect(verdict({ ...evidence, [key]: null }, profile)).toBe("UNVERIFIED");
			expect(verdict({ ...evidence, [key]: false }, profile)).toBe("MISMATCH");
		}
		const veto = { ...first, state: step(seal, { type: "RECOVER" }, profile) };
		expect(verdict({ ...evidence, first: veto, second: veto }, profile)).toBe(
			"UNVERIFIED",
		);
	});
});
describe("P2.1y offline audit", () => {
	it("separates RECORDED from two reads, replay, sale reconciliation, timing and verified rollback", () => {
		expect(verdict(audit)).toBe("MATCH");
		for (const key of [
			"first",
			"second",
			"replay",
			"sale",
			"chronology",
			"dormant",
		])
			expect(verdict({ ...audit, [key]: null })).toBe("UNVERIFIED");
		for (const key of ["replay", "sale", "chronology", "dormant"])
			expect(verdict({ ...audit, [key]: false })).toBe("MISMATCH");
		const unclosed = { ...read, state: closing };
		expect(verdict({ ...audit, first: unclosed, second: unclosed })).toBe(
			"UNVERIFIED",
		);
	});
	it("rejects divergent roots, byte counts, hashes, identities or contradictory metadata", () => {
		for (const patch of [
			{ root: read.hash },
			{ hash: read.root },
			{ bytes: read.bytes - 1 },
			{ pages: read.pages - 1 },
			{ state: { ...recorded, version: ready.bootId } },
		])
			expect(verdict({ ...audit, second: { ...read, ...patch } })).toBe(
				"MISMATCH",
			);
		const wrong = { ...read, state: { ...recorded, object: "P2.1x-v1" } };
		expect(verdict({ ...audit, first: wrong, second: wrong })).toBe("MISMATCH");
	});
	it("allows 8 MiB over up to 32 pages but refuses impossible or oversized export bounds", () => {
		const max = { ...read, bytes: 8 * 1024 * 1024, pages: 32 };
		expect(verdict({ ...audit, first: max, second: max })).toBe("MATCH");
		for (const patch of [
			{ bytes: max.bytes + 1 },
			{ pages: 33 },
			{ pages: 15 },
			{ pages: 1.5 },
			{ bytes: 0 },
		]) {
			const bad = { ...max, ...patch };
			expect(verdict({ ...audit, first: bad, second: bad })).toBe("MISMATCH");
		}
	});
});
