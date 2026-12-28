import {
	autonomousCalendar,
	autonomousGates,
	autonomousHash as hash,
	preparePaperStopAutonomous,
} from "./paper-stop-autonomous-admission.js";
import type {
	ReleaseDossier,
	ReleaseMissing,
	PaperStopAutonomousReleaseState as State,
} from "./paper-stop-autonomous-release.types.js";
import { sameJson } from "./paper-stop-market-relay.book.js";

// La coquille vérifie et consomme le défi avec les dix signatures sur le dossier canonique.
// Ne garder ni les justificatifs ni des reçus réutilisables dans le diagnostic.
export function diagnoseReleaseDossier(
	s: State,
	p: ReleaseDossier | null,
	remoteHash: string,
): Partial<State> {
	const missing: ReleaseMissing[] = ["DOSSIER", "CALENDAR", ...autonomousGates];
	const blocked = (consumed = s.consumed): Partial<State> => ({
		code: "BLOCKED",
		validUntil: null,
		missing: Object.freeze(missing),
		consumed,
	});
	const c = s.candidate;
	if (
		!c ||
		p?.verdict !== "READY" ||
		!hash(p.challenge) ||
		s.consumed.includes(p.challenge)
	)
		return blocked();
	const consumed = Object.freeze([...s.consumed, p.challenge]);
	const { manifest: m, evidence: e, justifications: j } = p;
	if (
		!m ||
		!e ||
		!s.workerVersion ||
		m.workerVersion !== s.workerVersion ||
		p.configHash !== c.configHash ||
		m.codeHash !== c.codeHash ||
		m.image !== c.image ||
		m.mode !== c.mode ||
		m.run !== c.run ||
		m.startAt !== c.startAt ||
		m.qualifiedAt !== c.qualifiedAt ||
		!sameJson(m.policy, c.policy) ||
		e.remoteHash !== remoteHash ||
		e.remote !== "MATCH"
	)
		return blocked(consumed);
	if (
		(m.mode === "EARLY"
			? e.stopDay === "RESERVED" && e.pilot === "UNVERIFIED"
			: e.stopDay === "RELEASED") &&
		Array.isArray(e.reservations) &&
		autonomousCalendar(m.mode, m.startAt, e.reservations, m.qualifiedAt)
	)
		missing.splice(1, 1);
	if (
		!Array.isArray(e.receipts) ||
		!j ||
		typeof j !== "object" ||
		Array.isArray(j)
	)
		return blocked(consumed);
	for (const gate of autonomousGates) {
		const rows = e.receipts.filter((r) => r?.gate === gate),
			r = rows[0];
		if (
			rows.length === 1 &&
			r &&
			r.hash === m.hash &&
			r.run === m.run &&
			r.origin === "PRIVATE_VERIFIED" &&
			r.verifiedAt <= s.lastAt &&
			r.expiresAt >= m.leaseUntil &&
			hash(r.digest) &&
			Object.hasOwn(j, gate) &&
			j[gate] === r.digest
		)
			missing.splice(missing.indexOf(gate), 1);
	}
	// Un dossier signé conforme ne remplace pas une pièce justificative absente.
	if (
		(e.pilot === "MATCH" || e.pilot === "UNVERIFIED") &&
		Object.keys(j).every((key) => autonomousGates.some((g) => g === key)) &&
		preparePaperStopAutonomous(m, e, s.lastAt) === "READY"
	)
		missing.shift();
	if (missing.length) return blocked(consumed);
	return {
		code: "VERIFIED",
		validUntil: Math.min(m.watchUntil, m.startAt),
		missing: Object.freeze([]),
		consumed,
	};
}
