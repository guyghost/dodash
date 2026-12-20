import { expect, it } from "vitest";
import { ABC_REHEARSAL_ID } from "./paper-abc-activation.proofs.js";
import { ABC_CONTINUOUS as pilot } from "./paper-abc-continuous.js";
import {
	ABC_EXPERIMENT,
	ABC_EXPERIMENT_LOCAL_ID,
} from "./paper-abc-experiment.calendar.js";
import { ABC_PILOT } from "./paper-abc-pilot.js";
import {
	enablePaperAbcWatch,
	failPaperAbcWatch,
	initialPaperAbcWatch,
	resetPaperAbcWatch,
	resolvePaperAbcWatch,
	type WatchEvidence,
	type WatchRun,
	type WatchSnapshot,
} from "./paper-abc-watch.js";

const { runId, mode, version, firstClose, intervalMs, endAt, count } = pilot;
const expectedRun = { runId, mode, version, approved: true, private: true };
const idle = initialPaperAbcWatch();
const enabled = enablePaperAbcWatch(expectedRun, idle);
const rehearsal = {
	...expectedRun,
	runId: ABC_REHEARSAL_ID,
	version: ABC_PILOT.version,
};
const experiment = {
	...expectedRun,
	runId: ABC_EXPERIMENT_LOCAL_ID,
	version: ABC_EXPERIMENT.version,
};
function evidence(
	cursor: number,
	run: WatchRun = expectedRun,
): Exclude<WatchEvidence, null | string> {
	const { firstClose, intervalMs, count } =
		run.runId === ABC_EXPERIMENT_LOCAL_ID ? ABC_EXPERIMENT : pilot;
	return {
		runId: run.runId,
		version: run.version,
		control: {
			cursor,
			state: cursor === count ? "ended" : "waiting",
			stopped: false,
		},
		revisions: { A: cursor, B: cursor, C: cursor },
		lastClose: cursor === 0 ? null : firstClose + (cursor - 1) * intervalMs,
	};
}
function tick(
	sample: WatchEvidence,
	now: number,
	previous: WatchSnapshot = enabled,
	run: WatchRun = expectedRun,
) {
	return resolvePaperAbcWatch({
		expectedRun: run,
		previous,
		evidence: sample,
		now,
	});
}

it("V1 — désactivé sans configuration, identité stricte du manifeste privé", () => {
	expect(idle).toMatchObject({
		code: "DISABLED",
		state: "idle",
		sequence: 0,
		incident: null,
		effect: "NONE",
	});
	expect(enablePaperAbcWatch(null, idle)).toEqual(idle);
	expect(tick("UNAVAILABLE", firstClose, idle)).toEqual(idle);
	for (const change of [
		{ approved: false },
		{ private: false },
		{ runId: "ABC-DEMO-v1" },
		{ version: "v0" },
		{ mode: "REAL" },
	]) {
		const invalid = { ...expectedRun, ...change };
		expect(enablePaperAbcWatch(invalid, idle)).toMatchObject({
			state: "failed",
			code: "INVALID_CONFIG",
			effect: "NONE",
		});
		expect(
			resolvePaperAbcWatch({
				expectedRun: invalid,
				previous: enabled,
				evidence: evidence(1),
				now: firstClose,
			}).code,
		).toBe("INVALID_CONFIG");
	}
	expect(enabled).toMatchObject({ state: "waiting", code: "WAITING" });
});

it("P1.9d V4 — les trois identités privées sont disjointes, seule la répétition locale de janvier est admise", () => {
	const runs = [expectedRun, rehearsal, experiment];
	for (const run of runs) {
		const start = enablePaperAbcWatch(run, idle);
		expect(start.code).toBe("WAITING");
		for (const other of runs) {
			if (run === other) continue;
			expect(
				enablePaperAbcWatch({ ...run, version: other.version }, idle).code,
			).toBe("INVALID_CONFIG");
			expect(tick(evidence(0, other), firstClose, start, run).code).toBe(
				"INVALID_EVIDENCE",
			);
		}
	}
	for (const change of [
		{ runId: ABC_EXPERIMENT.runId },
		{ mode: "REAL" },
		{ private: false },
		{ approved: false },
	]) {
		expect(enablePaperAbcWatch({ ...experiment, ...change }, idle).code).toBe(
			"INVALID_CONFIG",
		);
	}
	for (const run of [expectedRun, rehearsal]) {
		const start = enablePaperAbcWatch(run, idle);
		expect(
			tick(evidence(2016, run), firstClose + 2015 * intervalMs, start, run)
				.code,
		).toBe("ON_TIME");
		expect(tick(evidence(8064, run), endAt, start, run).code).toBe("COMPLETE");
		expect(
			tick(
				{ ...evidence(1, run), lastClose: ABC_EXPERIMENT.firstClose },
				firstClose,
				start,
				run,
			).code,
		).toBe("INVALID_EVIDENCE");
	}
});

const experimentStart = enablePaperAbcWatch(experiment, idle);
function observe(
	sample: WatchEvidence,
	now: number,
	previous = experimentStart,
) {
	return tick(sample, now, previous, experiment);
}

it("P1.9d V4 — 2 016 clôtures de janvier, ni fin anticipée ni dépassement des révisions", () => {
	let previous = experimentStart;
	for (let i = 1; i <= 2016; i++) {
		const now = Date.UTC(2027, 0, 23, 0, 5 * i);
		previous = observe(evidence(i, experiment), now, previous);
		expect(previous.code).toBe(i === 2016 ? "COMPLETE" : "ON_TIME");
	}
	expect(previous).toMatchObject({
		state: "ended",
		now: Date.UTC(2027, 0, 30),
		cursor: 2016,
	});
	expect(observe("UNAVAILABLE", endAt, previous)).toEqual(previous);
	const last = evidence(2016, experiment);
	for (const sample of [
		{ ...evidence(1, experiment), lastClose: firstClose },
		{ ...last, control: { ...last.control, state: "waiting" as const } },
		{
			...last,
			control: { ...last.control, cursor: 2015 },
			lastClose: ABC_EXPERIMENT.endAt - intervalMs,
		},
		{ ...last, revisions: { ...last.revisions, C: 2017 } },
		evidence(2017, experiment),
	])
		expect(observe(sample, endAt).code).toBe("INVALID_EVIDENCE");
});

it.each([
	{ run: expectedRun, cursor: 0 },
	{ run: expectedRun, cursor: 2 },
	{ run: rehearsal, cursor: 2016 },
	{ run: experiment, cursor: 0 },
	{ run: experiment, cursor: 287 },
	{ run: experiment, cursor: 2015 },
])(
	"V1 / P1.9d V4 — seuils sur la clôture suivante et reprise, $run.runId, curseur $cursor",
	({ run, cursor }) => {
		const january = run.runId === ABC_EXPERIMENT_LOCAL_ID;
		const due = january
			? Date.UTC(2027, 0, 23, 0, 5 * (cursor + 1))
			: firstClose + cursor * intervalMs;
		const proof = evidence(cursor, run);
		const start = enablePaperAbcWatch(run, idle);
		const at = (delay: number, previous = start) =>
			tick(proof, due + delay, previous, run);
		const before = at(-1);
		expect(before).toMatchObject({
			state: cursor ? "healthy" : "waiting",
			code: cursor ? "ON_TIME" : "WAITING",
			effect: "NONE",
		});
		expect(at(299_999).code).toBe(before.code);
		const warning = at(300_000);
		expect(warning).toMatchObject({
			state: "warning",
			code: "LATE",
			effect: "INCIDENT_OPENED",
			sequence: 1,
			incident: {
				id: `${run.runId}:DELAY:1`,
				family: "DELAY",
				cursor,
				openedAt: due + 300_000,
			},
		});
		const repeated = at(899_999, warning);
		expect(repeated).toMatchObject({
			code: "LATE",
			effect: "NONE",
			incident: warning.incident,
		});
		const escalated = at(900_000, repeated);
		expect(escalated).toMatchObject({
			state: "critical",
			code: "LAG_LIMIT",
			sequence: 1,
			effect: "ESCALATED",
			incident: {
				id: warning.incident!.id,
				openedAt: warning.incident!.openedAt,
			},
		});
		expect(at(900_000, escalated).effect).toBe("NONE");
		const next = Math.min(cursor + 4, january ? 2016 : 8064);
		expect(
			tick(evidence(next, run), escalated.now, escalated, run),
		).toMatchObject({
			effect: "RESOLVED",
			code: next === 2016 ? "COMPLETE" : "ON_TIME",
		});
	},
);

it("V1/V2 — fin cohérente à 8 064 uniquement ; dernière preuve résout puis reste terminale", () => {
	const last = evidence(count);
	const almost = tick(evidence(count - 1), endAt + 900_000);
	expect(almost.code).toBe("LAG_LIMIT");
	const divergent = tick(
		{ ...last, revisions: { ...last.revisions, B: count - 1 } },
		almost.now,
		almost,
	);
	expect(divergent).toMatchObject({
		code: "UNSYNCHRONIZED",
		effect: "REPLACED",
	});
	const ended = tick(last, divergent.now, divergent);
	expect(ended).toMatchObject({
		state: "ended",
		code: "COMPLETE",
		cursor: 8064,
		effect: "RESOLVED",
		incident: null,
	});
	for (const next of [
		resetPaperAbcWatch(ended),
		enablePaperAbcWatch(expectedRun, ended),
		tick("UNAVAILABLE", endAt + 86400000, ended),
	]) {
		expect(next).toEqual({ ...ended, effect: "NONE" });
	}
});

it("V2 — refus des lectures malformées, identités, horloges, régressions et clôtures impossibles", () => {
	const proof = evidence(2);
	const previous = tick(proof, firstClose + intervalMs);
	for (const sample of [
		null,
		evidence(1),
		evidence(-1),
		evidence(2.5),
		evidence(count + 1),
		evidence(3),
		{ ...proof, runId: "wrong" },
		{ ...proof, version: "wrong" },
		{ ...proof, lastClose: null },
		{ ...proof, lastClose: firstClose },
		{ ...proof, revisions: { ...proof.revisions, B: NaN } },
		{ ...proof, control: { ...proof.control, state: "ended" as const } },
		{ ...proof, control: { ...proof.control, stopped: true } },
	]) {
		expect(tick(sample, previous.now, previous)).toMatchObject({
			code: "INVALID_EVIDENCE",
			state: "failed",
			cursor: 2,
		});
	}
	for (const now of [
		NaN,
		Infinity,
		previous.now - 1,
		previous.now + 0.2,
		Number.MAX_SAFE_INTEGER,
	]) {
		expect(tick("UNAVAILABLE", now, previous)).toMatchObject({
			code: "INVALID_EVIDENCE",
			now: previous.now,
		});
	}
});

it("V2 — lecture rétablie sans progrès, remplacement de cause et résolution sur preuve commune fraîche", () => {
	const healthy = tick(evidence(1), firstClose);
	const outage = tick("UNAVAILABLE", firstClose + 1, healthy);
	expect(outage).toMatchObject({
		code: "UNAVAILABLE",
		state: "critical",
		effect: "INCIDENT_OPENED",
		cursor: 1,
	});
	const ping = tick(evidence(1), firstClose + 2, outage);
	expect(ping).toMatchObject({
		code: "UNAVAILABLE",
		effect: "NONE",
		incident: outage.incident,
	});
	const late = tick(evidence(1), firstClose + 2 * intervalMs, ping);
	expect(late).toMatchObject({ effect: "REPLACED", code: "LATE", sequence: 2 });
	const partial = tick(
		{ ...evidence(2), revisions: { A: 2, B: 2, C: 1 } },
		late.now,
		late,
	);
	expect(partial).toMatchObject({
		code: "UNSYNCHRONIZED",
		state: "critical",
		effect: "REPLACED",
		sequence: 3,
	});
	expect(partial.incident!.id).not.toBe(late.incident!.id);
	const still = tick(evidence(2), late.now, partial);
	expect(still).toMatchObject({
		code: "UNSYNCHRONIZED",
		effect: "NONE",
		incident: partial.incident,
	});
	const fresh = tick(evidence(3), late.now, still);
	expect(fresh).toMatchObject({
		code: "ON_TIME",
		state: "healthy",
		effect: "RESOLVED",
		incident: null,
		sequence: 3,
	});
	expect(tick(evidence(3), late.now, fresh).effect).toBe("NONE");
});

it("V2/V3 — redémarrage, déduplication et séquence indépendants du journal borné", () => {
	let previous = tick(evidence(1), firstClose);
	const ids = new Set<string>();
	for (let n = 0; n < 105; n++) {
		const current = tick(
			n % 2
				? { ...evidence(1), revisions: { A: 0, B: 1, C: 1 } }
				: "UNAVAILABLE",
			firstClose + n,
			previous,
		);
		ids.add(current.incident!.id);
		previous = enablePaperAbcWatch(expectedRun, structuredClone(current));
		expect(previous).toEqual({ ...current, effect: "NONE" });
	}
	expect(ids.size).toBe(105);
	expect(tick("UNAVAILABLE", firstClose + 105, previous)).toMatchObject({
		effect: "NONE",
		sequence: 105,
		incident: previous.incident,
	});
});

it.each([
	["failed", "ENGINE_FAILED"],
	["halted", "STOPPED"],
] as const)(
	"V3 — %s stable, RESET ne résout ni n'altère le pilote",
	(state, code) => {
		const proof = evidence(1);
		proof.control = { state, stopped: true, cursor: 1 };
		proof.revisions.B = 0;
		const original = structuredClone(proof);
		const stopped = tick(proof, firstClose);
		expect(stopped).toMatchObject({
			state,
			code,
			sequence: 1,
			effect: "INCIDENT_OPENED",
		});
		expect(tick(evidence(2), firstClose + intervalMs, stopped)).toEqual({
			...stopped,
			effect: "NONE",
		});
		const reset = resetPaperAbcWatch(stopped);
		expect(reset).toMatchObject({
			state: "idle",
			effect: "NONE",
			incident: null,
			cursor: 1,
			now: firstClose,
			sequence: 1,
		});
		const again = tick(
			proof,
			firstClose,
			enablePaperAbcWatch(expectedRun, reset),
		);
		expect(again.incident!.id).not.toBe(stopped.incident!.id);
		expect(proof).toEqual(original);
	},
);

it("V3 — panne de journal : aucune livraison, dernière occurrence durable conservée", () => {
	const previous = tick("UNAVAILABLE", firstClose);
	expect(failPaperAbcWatch(previous)).toEqual({
		...previous,
		state: "failed",
		code: "WRITE_FAILED",
		effect: "NONE",
	});
});
