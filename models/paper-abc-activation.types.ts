import type {
	ActivationDossier,
	ActivationSeal,
} from "./paper-abc-activation.proofs.js";
import type { ContinuousCode } from "./paper-abc-continuous.types.js";

export type ActivationControl =
	| "EMPTY"
	| "MATCH"
	| "CONFLICT"
	| "STOPPED"
	| "UNAVAILABLE"
	| "ENDED"
	| "FAILED";
export type ActivationInit =
	| "INIT_OK"
	| "INIT_UNKNOWN"
	| "CONFLICT"
	| "STOPPED"
	| "EXPIRED"
	| "MISSING_EVIDENCE"
	| "INVALID_CONFIG"
	| "NOT_AUTHORIZED";
export type ActivationCommand =
	| { type: "PREPARE" | "RECHECK" | "RECOVER" | "STOP" | "TICK" }
	| { type: "ARM"; runId: string; key: string; human: boolean }
	| { type: "RESET"; human: boolean; reconciled: boolean };
export type ActivationTick = { code: ContinuousCode; ended: boolean };
export type ActivationEvent =
	| ActivationCommand
	| { type: "CHECKED"; dossier: ActivationDossier | null }
	| { type: "INITIALIZED"; result: ActivationInit }
	| { type: "CONTROL"; result: ActivationControl }
	| { type: "STOP_RESULT"; durable: boolean }
	| { type: "TICK_RESULT"; result: ActivationTick };
export type ActivationSnapshot = {
	state:
		| "idle"
		| "checking"
		| "ready"
		| "rechecking"
		| "initializing"
		| "recovering"
		| "blocked"
		| "waiting"
		| "ticking"
		| "halted"
		| "failed"
		| "ended";
	code:
		| ContinuousCode
		| ActivationInit
		| "CHECKING"
		| "READY"
		| "RECOVERED"
		| "STOP_PENDING";
	effect:
		| "NONE"
		| "READ_PROOFS"
		| "INIT_ONCE"
		| "READ_CONTROL"
		| "PERSIST_STOP"
		| "RUN_TICK";
	now: number;
	seal: ActivationSeal | null;
};
/** Local synchronous control plane. Only calculation of a tick may yield. */
export interface ActivationEffects {
	now(): number;
	read(): ActivationDossier;
	initialize(
		seal: ActivationSeal,
		read: () => ActivationDossier,
		now: () => number,
	): ActivationInit;
	readControl(seal: ActivationSeal): ActivationControl;
	stop(): void;
	tick(seal: ActivationSeal): Promise<ActivationTick>;
}
