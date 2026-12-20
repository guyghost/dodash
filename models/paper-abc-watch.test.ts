import { expect, it } from "vitest";
import { ABC_CONTINUOUS as pilot } from "./paper-abc-continuous.js";
import {
	enablePaperAbcWatch,
	failPaperAbcWatch,
	initialPaperAbcWatch,
	resetPaperAbcWatch,
	resolvePaperAbcWatch,
	type WatchEvidence,
	type WatchSnapshot,
} from "./paper-abc-watch.js";

const { runId, mode, version, firstClose, intervalMs, endAt, count } = pilot;
const expectedRun = { runId, mode, version, approved: true, private: true };
const idle = initialPaperAbcWatch();
const enabled = enablePaperAbcWatch(expectedRun, idle);
function evidence(cursor: number): Exclude<WatchEvidence, null | string> {
	return {
		runId,
		version,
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
) {
	return resolvePaperAbcWatch({ expectedRun, previous, evidence: sample, now });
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

it.each([0, 2])(
	"V1 — seuils sur la clôture suivante, curseur %i, y compris absence de premier lot",
	(cursor) => {
		const due = firstClose + cursor * intervalMs;
		const proof = evidence(cursor);
		const before = tick(proof, due - 1);
		expect(before).toMatchObject({
			state: cursor ? "healthy" : "waiting",
			code: cursor ? "ON_TIME" : "WAITING",
			effect: "NONE",
		});
		expect(tick(proof, due + 299_999).code).toBe(before.code);
		const warning = tick(proof, due + 300_000);
		expect(warning).toMatchObject({
			state: "warning",
			code: "LATE",
			effect: "INCIDENT_OPENED",
			sequence: 1,
			incident: { family: "DELAY", cursor, openedAt: due + 300_000 },
		});
		const repeated = tick(proof, due + 899_999, warning);
		expect(repeated).toMatchObject({
			code: "LATE",
			effect: "NONE",
			incident: warning.incident,
		});
		const escalated = tick(proof, due + 900_000, repeated);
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
		expect(tick(proof, due + 900_000, escalated).effect).toBe("NONE");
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
