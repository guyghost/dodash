import type {
	AutonomousNetworkFailure,
	AutonomousNetworkHalt,
} from "./paper-stop-autonomous-network.types.js";
export type AutonomousSharedProbeFailure = AutonomousNetworkFailure;
type Halt = Exclude<AutonomousNetworkHalt, "WATCH_LOST">;
export type AutonomousSharedProbeResult = Readonly<{
	type: "RESULT";
	at: number;
	family: "L2" | "CANDLE";
	productId: string;
	sentAt: number;
	receivedAt: number;
	bookAt: number | null;
}>;
export type AutonomousSharedProbeEvent =
	| AutonomousSharedProbeResult
	| Readonly<
			{ at: number } & (
				| {
						type: "TICK";
						probeAt: number;
						scheduledTime: number;
						version: string;
						owner: string;
				  }
				| { type: "DISPATCH" | "SEAL" | Halt }
				| { type: "FAIL"; code: AutonomousSharedProbeFailure }
			)
	  >;
export type AutonomousSharedProbeState = Readonly<{
	phase: "idle" | "reserved" | "reading" | "ended" | "halted" | "failed";
	code:
		| "IDLE"
		| "RESERVED"
		| "READING"
		| "RECORDED"
		| Halt
		| AutonomousSharedProbeFailure;
	at: number;
	probeAt: number;
	version: string;
	owner: string;
	dispatchedAt: number;
	results: readonly AutonomousSharedProbeResult[];
}>;
