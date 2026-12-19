import { expect, it } from "vitest";
import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import {
	ABC_MONITOR,
	paperAbcMonitorEvidence,
	resolvePaperAbcMonitor,
} from "./paper-abc-monitor.js";

const evidence = paperAbcMonitorEvidence();
const due = Date.UTC(2027, 1, 2, 8, 5);

it.each([
	[299999, "WAITING"],
	[300000, "LATE"],
	[899999, "LATE"],
	[900000, "LAG_LIMIT"],
] as const)("V1 : %i ms depuis la prochaine clôture → %s", (offset, code) => {
	const result = resolvePaperAbcMonitor({ evidence, now: due + offset });
	expect(result).toMatchObject({
		code,
		delayMs: offset,
		nextClose: due,
		lastClose: Date.UTC(2027, 1, 2, 8),
		cursor: 96,
		comparable: true,
	});
	expect(result.evidence.state).toBe("waiting");
});

it("V1 : sans lot, jamais vert ; après la dernière clôture, aucune nouvelle échéance", () => {
	const none = paperAbcMonitorEvidence(0);
	expect(
		resolvePaperAbcMonitor({
			evidence: none,
			now: ABC_CONTINUOUS.firstClose - 1,
		}),
	).toMatchObject({
		status: "waiting",
		code: "WAITING",
		lastClose: null,
		nextClose: ABC_CONTINUOUS.firstClose,
		comparable: false,
		incident: null,
	});
	const ended = paperAbcMonitorEvidence(ABC_MONITOR.total);
	expect(
		resolvePaperAbcMonitor({ evidence: ended, now: Date.UTC(2027, 2, 3) }),
	).toMatchObject({
		status: "ended",
		code: "ENDED",
		lastClose: Date.UTC(2027, 1, 2, 12),
		nextClose: null,
		delayMs: 0,
		incident: null,
		comparable: true,
	});
});

it("V1 : dates, identifiants, curseurs et états incohérents bloquent toute comparaison", () => {
	for (const now of [
		NaN,
		Infinity,
		1.5,
		-1,
		Number.MAX_SAFE_INTEGER,
		evidence.lastClose! - 1,
	]) {
		expect(resolvePaperAbcMonitor({ evidence, now })).toMatchObject({
			code: "INVALID_EVIDENCE",
			comparable: false,
		});
	}
	for (const change of [
		{ version: "unknown" },
		{ simulationId: 0 },
		{ runId: "OTHER" },
		{ state: "failed" as const },
		{ state: "ended" as const },
		{ cursor: 145 },
		{ lastClose: due },
		{ revisions: { A: 96, B: 97, C: 96 } },
		{ revisions: { A: 95, B: 95, C: 95 } },
	]) {
		expect(
			resolvePaperAbcMonitor({
				evidence: { ...evidence, ...change },
				now: due,
			}),
		).toMatchObject({ status: "failed", comparable: false });
	}
});

it("V1/V2 : priorité des preuves, de l’arrêt, de la désynchronisation puis de la fin sur le retard", () => {
	const now = due + 900_000;
	const desync = { ...evidence, revisions: { A: 96, B: 95, C: 96 } };
	expect(resolvePaperAbcMonitor({ evidence: desync, now })).toMatchObject({
		code: "UNSYNCHRONIZED",
		comparable: false,
		lastClose: Date.UTC(2027, 1, 2, 7, 55),
	});
	const halted = { ...desync, state: "halted" as const };
	expect(resolvePaperAbcMonitor({ evidence: halted, now })).toMatchObject({
		code: "HALTED",
		comparable: false,
	});
	expect(
		resolvePaperAbcMonitor({ evidence: { ...halted, runId: "" }, now }).code,
	).toBe("INVALID_EVIDENCE");
	const ended = {
		...paperAbcMonitorEvidence(144),
		revisions: { A: 144, B: 144, C: 143 },
	};
	expect(
		resolvePaperAbcMonitor({ evidence: ended, now: ended.lastClose! }).code,
	).toBe("UNSYNCHRONIZED");
});

it("V2 : un ping ne résout pas un retard, seules les révisions prouvées à heure non décroissante le peuvent", () => {
	const now = due + 300_000;
	const previous = resolvePaperAbcMonitor({ evidence, now });
	const ping = resolvePaperAbcMonitor({ previous, evidence, now: now + 1000 });
	expect(ping.incident).toBe(previous.incident);
	expect(ping.history).toBe(previous.history);
	for (const input of [
		{ now: now - 1, evidence },
		{ now, evidence: paperAbcMonitorEvidence(95) },
		{ now, evidence: paperAbcMonitorEvidence(96, 2) },
		{ now, evidence: paperAbcMonitorEvidence(99) },
	]) {
		expect(resolvePaperAbcMonitor({ ...input, previous }).code).toBe(
			"INVALID_EVIDENCE",
		);
	}
	const recovery = resolvePaperAbcMonitor({
		previous: ping,
		evidence: paperAbcMonitorEvidence(98),
		now: ping.now,
	});
	expect(recovery.code).toBe("HEALTHY");
	expect(recovery.history.at(-1)).toMatchObject({
		type: "RESOLVED",
		key: previous.incident?.key,
		at: ping.now,
	});
});
