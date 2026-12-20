import {
	ABC_REHEARSAL_ID,
	type ActivationDossier,
	type ActivationReceipt,
	rehearsalCandidateSha256,
	rehearsalReceiptKey,
} from "./paper-abc-activation.proofs.js";
import { ABC_PILOT } from "./paper-abc-pilot.js";

/** Fabricated attestations, never proof of a deployment or of Worker parity. */
export function rehearsalDossier(now: number): ActivationDossier {
	const artifact = {
		runId: ABC_REHEARSAL_ID,
		target: "LOCAL_SQLITE",
		candidateSha256: rehearsalCandidateSha256,
		codeSha256: "1".repeat(64),
		dependenciesSha256: "2".repeat(64),
		engineSha256: "3".repeat(64),
		numericProfile: ABC_PILOT.numericProfile,
		schema: ABC_PILOT.schema,
	};
	function receipt(
		gate: ActivationReceipt["gate"],
		claims: ActivationReceipt["claims"],
	): ActivationReceipt {
		return {
			gate,
			id: `local:${gate}:${now}`,
			artifact: { ...artifact },
			verifiedAt: now,
			expiresAt: now + 300_000,
			claims,
		};
	}
	const receipts = [
		receipt("MANIFEST", { binary: true, dependencies: true, profile: true }),
		receipt("NUMERIC_PARITY", {
			oracleSha256: ABC_PILOT.oracleSha256,
			lots: 144,
			indicators: ABC_PILOT.indicators,
			exact: true,
			rounded: false,
			targetEngine: true,
		}),
		receipt("WATCH", { independent: true, incidentThenRecovery: true }),
		receipt("STOP", { durable: true, preTransactionVeto: true }),
		receipt("BUDGET", { lots: 8064, limits: true, cost: true }),
	];
	receipts.push(
		receipt("APPROVAL", {
			human: true,
			approved: rehearsalReceiptKey(receipts),
		}),
	);
	return {
		[Symbol.for("dodash.abc.local-rehearsal.v1")]: true,
		candidate: ABC_PILOT,
		artifact,
		receipts,
	};
}
