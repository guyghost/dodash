import type {
	AutonomousNetworkFailure,
	AutonomousNetworkHalt,
} from "./paper-stop-autonomous-network.types.js";
export type LinkReason = AutonomousNetworkFailure | AutonomousNetworkHalt;
type Binding = { session: string; generation: number };
type Group = Readonly<{ groupHash: string; keys: readonly string[] }>;
type Profile = {
	profile: "LINK_LOCAL_V1";
	routeHash: string;
	targetHash: string;
	peerHash: string;
	leaseUntil: number;
	watchUntil: number;
};
export type LinkEvent = Readonly<
	{ now: number } & (
		| ({ type: "OPEN" } & Binding & Profile)
		| ({ type: "RESERVE" } & Group)
		| { type: "RESERVED"; groupHash: string }
		| { type: "READ" | "RECEIVED"; keyHash: string }
		| { type: AutonomousNetworkHalt | "STOPPED" | "TIMEOUT" }
		| { type: "FAIL"; code: AutonomousNetworkFailure }
		| ({ type: "RESET" } & Binding)
	)
>;
export type LinkState = Readonly<
	Binding &
		Omit<Profile, "profile"> & {
			profile: Profile["profile"] | null;
			phase: "idle" | "ready" | "reserving" | "stopping" | "halted" | "failed";
			code:
				| "IDLE"
				| "READY"
				| "RESERVING"
				| "RESERVED"
				| "READ"
				| "RECEIVED"
				| LinkReason;
			at: number;
			reason: LinkReason | null;
			confirmed: boolean;
			pending: Group | null;
			available: readonly string[];
			inFlight: readonly string[];
			sessions: readonly string[];
			groups: readonly string[];
			keys: readonly string[];
		}
>;
