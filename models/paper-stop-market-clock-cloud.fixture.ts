import { arm, trace } from "./paper-stop-market-clock.fixture.js";
import type { StopMarketClockEvent } from "./paper-stop-market-clock.types.js";
import type {
	StopMarketClockCloudEvent as Event,
	StopMarketClockCloudFrame as Frame,
} from "./paper-stop-market-clock-cloud.types.js";
import { hash, start } from "./paper-stop-market-window.fixture.js";
export const session = "P2.1x-injected-v1",
	bootId = "268369b2-758c-4c52-86ab-b6fcf9e342b6";
export const reserve = { type: "RESERVE", session, mode: "INJECTED" } as const;
export const ready = {
	type: "READY",
	bootId,
	platform: "darwin",
	arch: "arm64",
	node: "22.17.1",
	protocol: "P2.1x-v1",
} as const;
export const stopped = {
	type: "STOPPED",
	destroyed: true,
	verified: true,
} as const;
// Empreintes factices : le calcul SHA et la vérification des preuves brutes restent dans la coquille.
const id = (n: number) => n.toString(16).padStart(64, "0");
const head = (seq: number) => ({
	session,
	bootId,
	seq,
	previous: id(seq - 1),
	digest: id(seq),
});
export const prefix = {
	...head(1),
	kind: "PREFIX",
	data: {
		source: { start },
		checkpoint: { sourceHash: hash },
		step: arm.event.step,
		manifest: {
			sourceHash: hash,
			bookHash: hash,
			traceHash: hash,
			checkpointHash: hash,
		},
	},
} as const;
export const frame = (frame: Frame) =>
	({ type: "FRAME", frame, digest: frame.digest, verified: true }) as const;
export const sync = ({ session, bootId, seq, digest }: Frame) =>
	({ type: "SYNCED", session, bootId, seq, digest }) as const;
export function seal(
	events: readonly StopMarketClockEvent[],
	acks: number[] = Array(249).fill(0),
) {
	let seq = 0;
	const compact = events.map((e) =>
		e.type === "ARM" || e.type === "COMMIT"
			? { ...e, event: { seq: ++seq, digest: hash } }
			: e,
	);
	const frame = {
		...head(250),
		kind: "SEAL",
		data: {
			trace: {
				mode: "INJECTED",
				version: "P2.1w-v1",
				events: compact,
				traceHash: hash,
				journalHash: hash,
			},
			acks,
		},
	} as const;
	return {
		type: "SEAL",
		frame,
		digest: frame.digest,
		events,
		verified: true,
	} as const;
}
export function run() {
	const { events } = trace(),
		frames: Frame[] = [prefix];
	for (const e of events) {
		if (e.type !== "ARM" && e.type !== "COMMIT") continue;
		const event = e.event;
		frames.push({
			...head(frames.length + 1),
			kind: "RELAY",
			data: {
				event,
				payload: event.type === "BEGIN" ? [[], [], [], []] : null,
			},
		});
	}
	const journal: Event[] = [
		reserve,
		ready,
		...frames.flatMap((f) => [frame(f), sync(f)]),
	];
	return { events, frames, journal, seal: seal(events) };
}
