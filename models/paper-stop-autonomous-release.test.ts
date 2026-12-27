import { describe, expect, it } from "vitest";
import report from "../docs/operations/evidence-paper-stop-market-clock-remote-checkpoint-2026-12-26.json";
import { autonomousGates } from "./paper-stop-autonomous-admission.js";
import {
	base,
	deploy,
	diagnose,
	dossier,
	now,
	path,
	prepare,
	qualify,
	stage,
} from "./paper-stop-autonomous-release.fixture.js";
import {
	type PaperStopAutonomousReleaseEvent as Event,
	initialPaperStopAutonomousRelease as init,
	inspectPaperStopAutonomousRelease as inspect,
	resolvePaperStopAutonomousRelease as step,
} from "./paper-stop-autonomous-release.js";
import { STOP_DAY } from "./paper-stop-day.js";

const checking = step(init(), prepare),
	qualified = step(checking, qualify),
	staged = step(qualified, stage),
	dormant = step(staged, deploy),
	verified = step(dormant, diagnose);
describe("P2.1z2 offline preparation", () => {
	it("is disabled without a candidate and blocked on absent evidence at each step", () => {
		expect(step(init(), { ...prepare, candidate: null }).code).toBe("DISABLED");
		for (const [s, e, key] of [
			[checking, qualify, "QUALIFICATION"],
			[qualified, stage, "STAGED"],
			[staged, deploy, "DEPLOYED"],
			[dormant, diagnose, "DOSSIER"],
		] as const) {
			const r = step(s, { ...e, proof: null });
			expect(r.status).toBe(s.status);
			expect(r.code).toBe("BLOCKED");
			expect(inspect(r, now).missing).toContain(key);
		}
		expect(
			step(checking, {
				...qualify,
				proof: { verdict: "BLOCKED", remoteHash: null },
			}).code,
		).toBe("BLOCKED");
		expect(staged.workerVersion).toBeNull();
		expect(staged.status).toBe("staged");
	});
	it("binds immutable DAY policy and refuses simulation, continuous, a future version or an old image", () => {
		const candidate = prepare.candidate;
		for (const patch of [
			{ run: "SIM-PAPER-C" },
			{ mode: "CONTINUOUS" },
			{ workerVersion: "planned" },
			{ image: report.imageDigest },
			{ policy: { ...candidate.policy, bookMs: 2001 } },
			{ codeHash: "bad" },
			{ startAt: candidate.startAt + 1 },
		])
			expect(
				step(init(), {
					...prepare,
					candidate: { ...candidate, ...patch },
				} as Event).code,
			).toBe("INVALID_CONFIG");
		expect(Object.isFrozen(checking.candidate?.policy)).toBe(true);
	});
	it("requires the private replay projection; report, MATCH, relabelled campaign, pins or duplicate read are not proof", () => {
		const p = qualify.proof;
		expect(p).toMatchObject({
			profile: report.profile,
			cronAt: report.cronAt,
			exportHash: report.exportHash,
			root: report.storage.root,
			finalBookHash: report.finalBookHash,
			sealHash: report.sealHash,
			sqliteSha256: report.sqliteSha256,
			firstReadAt: report.monitor.firstReadAt,
			secondReadAt: report.monitor.secondReadAt,
		});
		for (const proof of [
			report,
			{ verdict: "MATCH" },
			{ verdict: "MISMATCH", remoteHash: null },
			{ ...p, origin: "SIMULATE" },
			{ ...p, profile: "clock-remote" },
			{ ...p, cronAt: p.cronAt + 60000 },
			{ ...p, remoteHash: p.exportHash },
			{ ...p, remoteHash: p.root },
			{ ...p, remoteHash: p.finalBookHash },
			{ ...p, sqliteSha256: p.root },
			{ ...p, sealHash: p.exportHash },
			{ ...p, secondReadAt: p.firstReadAt },
		])
			expect(step(checking, { ...qualify, proof } as Event).code).toBe(
				"MISMATCH",
			);
		expect(qualified.status).toBe("qualified");
	});
	it("cannot substitute staged bytes, configuration, rollback or private dormancy", () => {
		for (const patch of [
			{ image: report.imageDigest },
			{ configHash: report.exportHash },
			{ codeHash: report.exportHash },
			{ buildHash: "" },
			{ testsHash: "" },
			{ rollbackHash: "" },
		])
			expect(
				step(qualified, { ...stage, proof: { ...stage.proof, ...patch } }).code,
			).toBe("MISMATCH");
		for (const patch of [
			{ workerVersion: "unpublished" },
			{ approved: false },
			{ bindings: false },
			{ triggers: 1 },
			{ routes: 1 },
			{ instances: 1 },
			{ rollbackHash: report.exportHash },
			{ image: report.imageDigest },
		])
			expect(
				step(staged, { ...deploy, proof: { ...deploy.proof, ...patch } }).code,
			).toBe("MISMATCH");
		expect(dormant.status).toBe("dormant");
	});
	it("prohibits out-of-order transitions, resets during preparation and any launch", () => {
		for (const [s, e] of [
			[init(), qualify],
			[checking, deploy],
			[qualified, diagnose],
			[staged, diagnose],
			[dormant, stage],
			[verified, prepare],
			[checking, { ...base, type: "RESET" }],
		] as const)
			expect(step(s, e).code).toBe("INVALID_PROOF");
		for (const type of ["ARM", "SIMULATE", "SCHEDULER"])
			expect(step(verified, { ...base, type } as Event).status).toBe("failed");
	});
	it("requires monotone UTC and expires exactly at the exclusive start", () => {
		for (const t of [now - 1, now + 0.5, NaN]) {
			expect(step(checking, { ...qualify, now: t }).code).toBe("INVALID_TIME");
			expect(inspect(checking, t).code).toBe("INVALID_TIME");
		}
		expect(
			step(checking, { ...qualify, now: STOP_DAY.startAt - 1 }).status,
		).toBe("qualified");
		expect(step(checking, { ...qualify, now: STOP_DAY.startAt }).code).toBe(
			"EXPIRED",
		);
		expect(inspect(staged, STOP_DAY.startAt).code).toBe("EXPIRED");
	});
	it("keeps vetoes stable and fences all stale observations after RESET", () => {
		for (const e of [
			{ ...base, type: "STOP" },
			{ ...base, type: "UNCERTAIN" },
			{ ...base, type: "FAIL", code: "INVALID_CONFIG" },
		] as const) {
			const stopped = step(verified, e);
			for (const late of path) expect(step(stopped, late)).toBe(stopped);
			const next = step(stopped, { ...base, type: "RESET" });
			expect(next).toMatchObject({
				generation: 2,
				status: "idle",
				workerVersion: null,
				stage: null,
				candidate: null,
			});
			expect(step(next, prepare).code).toBe("INVALID_PROOF");
			const replay = path.reduce(
				(s, event) => step(s, { ...event, generation: 2 }),
				next,
			);
			expect(replay.code).toBe("BLOCKED");
		}
	});
});
describe("P2.1z2 signed dossier diagnosis", () => {
	const { manifest: m, evidence: e } = dossier;
	it("returns only a dormant diagnosis and consumes a challenge once", () => {
		expect(inspect(verified, now)).toEqual({
			status: "dormant",
			code: "VERIFIED",
			missing: [],
		});
		expect(inspect(verified, m.watchUntil - 1).code).toBe("VERIFIED");
		expect(inspect(verified, m.watchUntil).code).toBe("BLOCKED");
		expect(step(verified, diagnose).code).toBe("BLOCKED");
		expect(step(verified, { ...diagnose, proof: null }).code).toBe("BLOCKED");
		expect(JSON.stringify(verified)).not.toContain(e.receipts[0]!.issuer);
	});
	it("blocks absent, unverified, wrong target, simulated, expired or unbound dossier", () => {
		for (const patch of [
			{ verdict: "BLOCKED" },
			{ challenge: "" },
			{ configHash: m.hash },
			{ manifest: { ...m, workerVersion: "v2" } },
			{ manifest: { ...m, mode: "CONTINUOUS" } },
			{ manifest: { ...m, enabled: false } },
			{ evidence: { ...e, candidate: "{}" } },
			{ evidence: { ...e, remoteHash: report.exportHash } },
			{ evidence: { ...e, remote: "UNVERIFIED" } },
		])
			expect(
				step(dormant, { ...diagnose, proof: { ...dossier, ...patch } } as Event)
					.code,
			).toBe("BLOCKED");
		expect(step(dormant, { ...diagnose, now: m.watchUntil }).code).toBe(
			"BLOCKED",
		);
	});
	it("requires exclusive calendar including warmup and the final wake", () => {
		for (const patch of [
			{ stopDay: "RESERVED" as const },
			...[STOP_DAY.archiveStart, STOP_DAY.lastDueAt].map((at) => ({
				reservations: [{ archiveStart: at, lastDueAt: at }],
			})),
		]) {
			const r = step(dormant, {
				...diagnose,
				proof: { ...dossier, evidence: { ...e, ...patch } },
			});
			expect(r.missing).toContain("CALENDAR");
			expect(r.code).toBe("BLOCKED");
		}
	});
	it.each(autonomousGates)(
		"identifies absent or mismatched %s receipt and underlying proof",
		(gate) => {
			const receipts = e.receipts.filter((r) => r.gate !== gate);
			const partial = { ...dossier.justifications };
			delete partial[gate];
			for (const justifications of [
				partial,
				{ ...dossier.justifications, [gate]: m.hash },
			]) {
				const r = step(dormant, {
					...diagnose,
					proof: { ...dossier, justifications },
				});
				expect(r.missing).toEqual([gate]);
				expect(r.code).toBe("BLOCKED");
			}
			for (const proof of [
				{ ...dossier, evidence: { ...e, receipts } },
				{
					...dossier,
					evidence: {
						...e,
						receipts: e.receipts.map((r) =>
							r.gate === gate ? { ...r, expiresAt: now } : r,
						),
					},
				},
			]) {
				const r = step(dormant, { ...diagnose, proof });
				expect(r.missing).toEqual(["DOSSIER", gate]);
				expect(r.code).toBe("BLOCKED");
			}
		},
	);
});
