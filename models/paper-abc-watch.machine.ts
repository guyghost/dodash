import { assign, createActor, fromPromise, setup, toPromise } from "xstate";
import {
	enablePaperAbcWatch,
	failPaperAbcWatch,
	initialPaperAbcWatch,
	resetPaperAbcWatch,
	resolvePaperAbcWatch,
	type WatchEvidence,
	type WatchRun,
	type WatchSnapshot,
} from "./paper-abc-watch.js";

export interface WatchEffects {
	expectedRun: WatchRun | null;
	now(): number;
	read(signal: AbortSignal): WatchEvidence | Promise<WatchEvidence>;
	journal: {
		load(): WatchSnapshot | null;
		save(previous: WatchSnapshot, next: WatchSnapshot): void;
	};
}
type Command = "ENABLE" | "TICK" | "RESET";
interface WatchContext {
	previous: WatchSnapshot;
	next: WatchSnapshot;
	evidence: WatchEvidence;
}

// One ephemeral actor per observation. A timeout cancels the read actor, so a
// delayed response cannot overwrite a later incident or trigger a second write.
function observationMachine(io: WatchEffects, expectedRun: WatchRun) {
	return setup({
		types: {
			context: {} as WatchContext,
			input: {} as WatchSnapshot,
			output: {} as WatchSnapshot,
		},
		actors: {
			read: fromPromise<WatchEvidence>(async ({ signal }) => io.read(signal)),
		},
		actions: {
			check: assign({
				next: ({ context }) =>
					resolvePaperAbcWatch({
						expectedRun,
						previous: context.previous,
						evidence: context.evidence,
						now: io.now(),
					}),
			}),
		},
	}).createMachine({
		id: "paperAbcWatch",
		initial: "reading",
		context: ({ input }) => ({
			previous: input,
			next: input,
			evidence: "UNAVAILABLE",
		}),
		states: {
			reading: {
				invoke: {
					src: "read",
					onDone: {
						target: "checking",
						actions: assign({ evidence: ({ event }) => event.output }),
					},
					onError: "checking",
				},
				after: { 10000: "checking" },
			},
			checking: { entry: "check", always: "done" },
			done: { type: "final" },
		},
		output: ({ context }) => context.next,
	});
}

/** One supervisor owns the read lock. The journal also compares the previous
 * checkpoint atomically to prevent a stale supervisor overwriting a newer one. */
export function createPaperAbcWatch(io: WatchEffects) {
	const expectedRun = io.expectedRun && Object.freeze({ ...io.expectedRun });
	const machine = expectedRun && observationMachine(io, expectedRun);
	let current = initialPaperAbcWatch(),
		durable = current,
		busy = false;
	const snapshot = (): WatchSnapshot =>
		structuredClone({ ...current, effect: "NONE" });
	async function send(
		command: Command,
	): Promise<WatchSnapshot | { code: "BUSY" }> {
		if (busy) return { code: "BUSY" };
		busy = true;
		try {
			let next: WatchSnapshot;
			if (command === "ENABLE") {
				if (current.state !== "idle") return snapshot();
				next = enablePaperAbcWatch(expectedRun, current);
				if (next.state !== "waiting") {
					current = next;
					return snapshot();
				}
				const saved = io.journal.load();
				if (saved) {
					durable = saved;
					if (saved.state !== "idle") {
						current = enablePaperAbcWatch(expectedRun, saved);
						return snapshot();
					}
					next = enablePaperAbcWatch(expectedRun, saved);
				}
			} else if (command === "RESET") {
				if (current.state !== "failed" && current.state !== "halted")
					return snapshot();
				next = resetPaperAbcWatch(current);
				if (!expectedRun || current.code === "INVALID_CONFIG") {
					current = next;
					return snapshot();
				}
			} else {
				if (
					command !== "TICK" ||
					!machine ||
					current.state === "idle" ||
					current.state === "failed" ||
					current.state === "halted" ||
					current.state === "ended"
				)
					return snapshot();
				next = await toPromise(
					createActor(machine, { input: current }).start(),
				);
			}
			io.journal.save(durable, next);
			current = durable = next;
		} catch {
			current = failPaperAbcWatch(current);
		} finally {
			busy = false;
		}
		return structuredClone(current);
	}
	return { send, snapshot };
}
