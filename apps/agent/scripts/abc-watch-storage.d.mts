import type { DatabaseSync } from "node:sqlite";
import type { WatchEvidence, WatchSnapshot } from "@dodash/models";

export function readWatchEvidence(
	db: DatabaseSync,
): Exclude<WatchEvidence, "UNAVAILABLE">;
export function createWatchJournal(
	db: DatabaseSync,
	runId: string,
): {
	load(): WatchSnapshot | null;
	save(previous: WatchSnapshot, next: WatchSnapshot): void;
	events(): WatchSnapshot[];
};
