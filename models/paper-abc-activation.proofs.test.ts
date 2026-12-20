import { describe, expect, it } from "vitest";
import { rehearsalDossier } from "./paper-abc-activation.fixture.js";
import {
	type ActivationDossier,
	checkActivationProofs as check,
	rehearsalCandidateSha256,
	rehearsalReceiptKey,
} from "./paper-abc-activation.proofs.js";
import {
	ABC_PILOT,
	initialPaperAbcPilot,
	type PilotGate,
	pilotCandidate,
} from "./paper-abc-pilot.js";

const now = ABC_PILOT.startAt - 3_600_000;
function receipt(d: ActivationDossier, gate: PilotGate) {
	const r = d.receipts.find((r) => r.gate === gate);
	if (!r) throw Error(gate);
	return r;
}
function approve(d: ActivationDossier) {
	receipt(d, "APPROVAL").claims.approved = rehearsalReceiptKey(
		d.receipts.filter((r) => r.gate !== "APPROVAL"),
	);
}
function seal(d: ActivationDossier, at = now) {
	const result = check(d, at);
	if (typeof result === "string") throw Error(result);
	return result;
}
describe("V1 — attestation locale P1.9c", () => {
	it("épingle l’empreinte du manifeste exact P1.9", async () => {
		const hash = await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(pilotCandidate),
		);
		expect(
			[...new Uint8Array(hash)]
				.map((n) => n.toString(16).padStart(2, "0"))
				.join(""),
		).toBe(rehearsalCandidateSha256);
	});
	it.each(initialPaperAbcPilot().missing)(
		"%s : absence, doublon, périmètre étranger, expiration et remplacement",
		(gate) => {
			const d = rehearsalDossier(now);
			const r = receipt(d, gate);
			const original = seal(d);
			expect(
				check({ ...d, receipts: d.receipts.filter((x) => x !== r) }, now),
			).toBe("MISSING_EVIDENCE");
			expect(check({ ...d, receipts: [...d.receipts, r] }, now)).toBe(
				"MISSING_EVIDENCE",
			);
			r.artifact.engineSha256 = "b".repeat(64);
			expect(check(d, now)).toBe("MISSING_EVIDENCE");
			r.artifact = { ...d.artifact };
			r.expiresAt = now + 100;
			approve(d);
			expect(seal(d, now + 99).expiresAt).toBe(now + 100);
			expect(check(d, now + 100)).toBe("EXPIRED");
			r.expiresAt = original.expiresAt;
			approve(d);
			expect(seal(d)).toEqual(original);
			r.id += ":replaced";
			if (gate !== "APPROVAL") expect(check(d, now)).toBe("MISSING_EVIDENCE");
			approve(d);
			expect(seal(d).key).not.toEqual(original.key);
		},
	);
	it("lie chaque exigence même après nouvelle approbation", () => {
		for (const r of rehearsalDossier(now).receipts) {
			for (const [key, v] of Object.entries(r.claims)) {
				const d = rehearsalDossier(now);
				receipt(d, r.gate).claims[key] =
					typeof v === "boolean" ? !v : "changed";
				if (r.gate !== "APPROVAL") approve(d);
				expect(check(d, now), `${r.gate}:${key}`).toBe("MISSING_EVIDENCE");
			}
		}
	});
	it("refuse des identités de reçu répétées et une sixième preuve du mauvais type", () => {
		const d = rehearsalDossier(now);
		receipt(d, "STOP").id = receipt(d, "WATCH").id;
		approve(d);
		expect(check(d, now)).toBe("MISSING_EVIDENCE");
		const other = rehearsalDossier(now);
		receipt(other, "STOP").gate = "WATCH";
		expect(check(other, now)).toBe("MISSING_EVIDENCE");
	});
	it("lie les heures de l’approbation finale, jamais antérieure aux cinq autres reçus", () => {
		const d = rehearsalDossier(now);
		const first = seal(d);
		const a = receipt(d, "APPROVAL");
		a.verifiedAt--;
		expect(check(d, now)).toBe("MISSING_EVIDENCE");
		a.verifiedAt = now + 1;
		expect(check(d, now)).toBe("MISSING_EVIDENCE");
		expect(seal(d, now + 1).key).not.toBe(first.key);
		a.verifiedAt = now;
		a.expiresAt++;
		expect(seal(d).expiresAt).toBe(first.expiresAt);
		expect(seal(d).key).not.toBe(first.key);
	});
	it("canonique malgré l’ordre de lecture; changement de code, dépendances ou moteur exige nouvelle approbation", () => {
		for (const key of [
			"codeSha256",
			"dependenciesSha256",
			"engineSha256",
		] as const) {
			const d = rehearsalDossier(now);
			const first = seal(d);
			d.receipts.reverse();
			for (const r of d.receipts)
				r.claims = Object.fromEntries(Object.entries(r.claims).reverse());
			expect(seal(d, now + 1)).toEqual(first);
			d.artifact[key] = "a".repeat(64);
			for (const r of d.receipts) r.artifact = { ...d.artifact };
			expect(check(d, now)).toBe("MISSING_EVIDENCE");
			approve(d);
			expect(seal(d).key).not.toBe(first.key);
		}
	});
	it("refuse même approuvés les profils, versions et empreintes incompatibles", () => {
		for (const change of [
			{ numericProfile: "rounded" },
			{ schema: 2 },
			{ candidateSha256: "1".repeat(64) },
			{ codeSha256: "!" },
		]) {
			const d = rehearsalDossier(now);
			Object.assign(d.artifact, change);
			for (const r of d.receipts) r.artifact = { ...d.artifact };
			approve(d);
			expect(check(d, now)).toBe("MISSING_EVIDENCE");
		}
	});
	it("aucun JSON auto-attesté ni identité de production", () => {
		const d = rehearsalDossier(now);
		expect(check(JSON.parse(JSON.stringify(d)), now)).toBe("NOT_AUTHORIZED");
		for (const change of [
			{ target: ABC_PILOT.namespace },
			{ runId: ABC_PILOT.runId },
		])
			expect(check({ ...d, artifact: { ...d.artifact, ...change } }, now)).toBe(
				"NOT_AUTHORIZED",
			);
	});
	it("contrôle le calendrier, le mode et l’horloge via le pilote", () => {
		const d = rehearsalDossier(ABC_PILOT.startAt - 1);
		expect(seal(d, ABC_PILOT.startAt - 1).expiresAt).toBe(ABC_PILOT.startAt);
		expect(check(d, ABC_PILOT.startAt)).toBe("EXPIRED");
		expect(check(d, Number.NaN)).toBe("INVALID_CONFIG");
		for (const change of [
			{ mode: "LIVE" },
			{ firstClose: ABC_PILOT.firstClose + 1 },
		])
			expect(
				check(
					{ ...d, candidate: { ...ABC_PILOT, ...change } as typeof ABC_PILOT },
					now,
				),
			).toBe("INVALID_CONFIG");
	});
});
