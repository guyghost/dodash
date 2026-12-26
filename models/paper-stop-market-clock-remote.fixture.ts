import {
	initialStopMarketClockRemote,
	resolveStopMarketClockRemote,
} from "./paper-stop-market-clock-remote.js";
import type { StopMarketClockRemoteProof } from "./paper-stop-market-clock-remote.types.js";
export const at = Date.UTC(2026, 11, 27, 17, 45),
	probeAt = String(at),
	image = `sha256:${"a".repeat(64)}`,
	bootId = "7d626d84-2c77-48ac-b1b4-018804198300";
export const tick = {
	type: "TICK",
	probeAt,
	scheduledTime: at + 43,
	now: at + 48,
	object: "P2.1y-v1",
	mode: "clock-remote",
	version: "740077a2-18e9-4ac4-b0f2-d9d2d49b252f",
	image,
} as const;
export const ready = {
	type: "READY",
	now: at + 4100,
	startedAt: at + 178,
	bootId,
	node: "22.23.3",
	platform: "linux",
	arch: "x64",
	image,
} as const;
const cloud = {
	status: "sealed",
	code: "SEALED",
	session: "P2.1x-v1",
	mode: "WALL",
	bootId,
	seq: 250,
	digest: "b".repeat(64),
	ack: null,
	saleSeq: 246,
} as const;
export const sealed = { type: "SEALED", now: at + 728000, cloud } as const;
export const stopped = {
	type: "STOPPED",
	now: at + 729000,
	destroyed: true,
	alarm: false,
	inFlight: false,
	cloud: { ...cloud, status: "ended", code: "MATCH" },
} as const;
export const events = [tick, ready, sealed, stopped] as const;
export const checkpointTick = {
	...tick,
	object: "P2.1y2-v1",
	mode: "clock-remote-checkpoint",
} as const;
export const recorded = events.reduce(
	(s, e) => resolveStopMarketClockRemote(s, e),
	initialStopMarketClockRemote(),
);
export const read = {
	state: recorded,
	root: "c".repeat(64),
	hash: "d".repeat(64),
	bytes: 2410000,
	pages: 20,
};
export const audit: StopMarketClockRemoteProof = {
	first: read,
	second: { ...read, state: { ...recorded } },
	replay: true,
	sale: true,
	chronology: true,
	dormant: true,
};
