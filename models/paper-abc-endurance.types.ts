export type EnduranceState =
	| "idle"
	| "checking"
	| "waiting"
	| "recovering"
	| "running"
	| "comparing"
	| "committing"
	| "draining"
	| "stopped"
	| "completed"
	| "halted"
	| "failed";

export interface EnduranceManifest {
	readonly runId: "ABC-ENDURANCE-v1";
	readonly version: string;
	readonly hashes: readonly string[];
	readonly issuedAt: number;
	readonly expiresAt: number;
	/** Attestation privée : quotas, tarifs, estimation ≤ 1 USD et plan de fermeture vérifiés. */
	readonly preflight: boolean;
}

export interface EnduranceEvidence {
	readonly authorized: boolean;
	/** Compteur durable avant réservation sur VERIFY ; réservation incluse ensuite. */
	readonly attempts: number;
	readonly dbBytes: number;
	readonly rowsWritten: number;
	readonly elapsedMs: number;
	/** Nombre de lots déjà inscrits. Jamais fourni par le client. */
	readonly cursor: number;
	readonly busy?: boolean;
	readonly stopped?: boolean;
	readonly proof?: "PRESENT" | "ABSENT" | "CONFLICT";
	readonly hash?: string;
	readonly revision?: number;
	readonly interrupted48?: boolean;
	readonly reconciled96?: boolean;
	readonly pausedAt?: number;
}

export type EnduranceEvent =
	| "PREFLIGHT"
	| "READY"
	| "INVALID_CONFIG"
	| "VERIFY"
	| "DUE"
	| "STAGED"
	| "MATCH"
	| "MISMATCH"
	| "COMMITTED"
	| "COMMIT_UNKNOWN"
	| "ABSENT"
	| "CONFLICT"
	| "STORAGE_UNAVAILABLE"
	| "STOP"
	| "OPERATOR_STOP"
	| "RUNTIME_ERROR"
	| "EXPIRED"
	| "BUDGET_LIMIT"
	| "CLEANUP_UNVERIFIED";

export type EnduranceCode =
	| EnduranceEvent
	| "IDLE"
	| "DUPLICATE"
	| "BUSY"
	| "FORBIDDEN"
	| "INTERRUPTED"
	| "PAUSE"
	| "COMPLETED"
	| "HALTED"
	| "FAILED";
export type EnduranceEffect =
	| "NONE"
	| "CHECK"
	| "ADMIT"
	| "RUN"
	| "COMPARE"
	| "COMMIT"
	| "INTERRUPT"
	| "READ"
	| "STOP";
export interface EnduranceInput {
	readonly state: EnduranceState;
	readonly manifest: EnduranceManifest;
	readonly event: EnduranceEvent;
	readonly evidence: EnduranceEvidence;
	readonly now: number;
}
export interface EnduranceResult {
	readonly state: EnduranceState;
	readonly code: EnduranceCode;
	readonly effect: EnduranceEffect;
}
