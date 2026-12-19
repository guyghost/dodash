import { createActor } from "xstate";
import { describe, expect, it } from "vitest";
import { paperAbcFixture } from "./paper-abc-parallel.fixture.js";
import { paperAbcParallelMachine } from "./paper-abc-parallel.machine.js";
import type {
	PaperAbcBatch,
	PaperAbcCursor,
} from "./paper-abc-parallel.types.js";

function start(cursor?: PaperAbcCursor) {
	const actor = createActor(paperAbcParallelMachine).start();
	actor.send({ type: "BEGIN_LOCAL_SIMULATION" });
	actor.send({
		type: "PREFLIGHT_OK",
		preflight: paperAbcFixture().preflight,
		...(cursor && { cursor }),
	});
	return actor;
}
function prepare(actor: ReturnType<typeof start>, batch: PaperAbcBatch) {
	actor.send({ type: "BATCH_RECEIVED", snapshot: batch.snapshot });
	for (const receipt of batch.receipts)
		actor.send({ type: "ARM_STAGED", receipt });
	actor.send({ type: "BATCH_READY" });
	expect(actor.getSnapshot().value).toBe("committing");
}

describe("P1.7a — synthetic barrier", () => {
	it("V1 fails closed before applying and requires RESET", () => {
		const { preflight, batch } = paperAbcFixture();
		const actor = createActor(paperAbcParallelMachine).start();
		actor.send({ type: "BEGIN_LOCAL_SIMULATION" });
		actor.send({
			type: "PREFLIGHT_OK",
			preflight: { ...preflight, mode: "LIVE" },
		});
		actor.send({ type: "BATCH_RECEIVED", snapshot: batch.snapshot });
		actor.send({ type: "BEGIN_LOCAL_SIMULATION" });
		expect(actor.getSnapshot().value).toBe("failed");
		actor.send({ type: "RESET" });
		expect(actor.getSnapshot().value).toBe("idle");
	});
	it("V2 retains one frozen view, waits for a delayed arm, publishes only on COMMIT_OK and ignores duplicates", () => {
		const { batch, duplicate, next } = paperAbcFixture();
		const actor = start(),
			{ snapshot, receipts } = batch;
		actor.send({ type: "BATCH_RECEIVED", snapshot: { ...snapshot, asOf: 0 } });
		expect(actor.getSnapshot().value).toBe("waiting");
		actor.send({ type: "BATCH_RECEIVED", snapshot });
		const view = actor.getSnapshot().context.batch!.snapshot;
		expect(
			Object.isFrozen(view) &&
				Object.isFrozen(view.candles) &&
				view.candles.every(Object.isFrozen),
		).toBe(true);
		snapshot.candles[0]!.price++;
		expect(view).toEqual(duplicate.snapshot);
		for (const receipt of receipts.slice(1))
			actor.send({ type: "ARM_STAGED", receipt });
		actor.send({ type: "BATCH_READY" });
		actor.send({ type: "COMMIT_OK" });
		expect(actor.getSnapshot().value).toBe("applying");
		expect(actor.getSnapshot().context.batch!.snapshot).toBe(view);
		actor.send({ type: "ARM_STAGED", receipt: receipts[0]! });
		receipts[0]!.revision++;
		actor.send({ type: "BATCH_READY" });
		expect(actor.getSnapshot().value).toBe("committing");
		expect(actor.getSnapshot().context.cursor).toEqual(batch.previous);
		actor.send({ type: "COMMIT_OK" });
		actor.send({ type: "BATCH_RECEIVED", snapshot: duplicate.snapshot });
		expect(actor.getSnapshot().value).toBe("waiting");
		expect(actor.getSnapshot().context).toMatchObject({
			cursor: next.previous,
			batch: null,
		});
	});
	it.each(["ARM_FAILED", "BATCH_TIMEOUT", "STOP", "COLLISION", "GAP"] as const)(
		"V2 discards preparation on %s",
		(type) => {
			const { batch, next } = paperAbcFixture();
			const actor = start();
			actor.send({ type: "BATCH_RECEIVED", snapshot: batch.snapshot });
			const staged = {
				type: "ARM_STAGED",
				receipt: batch.receipts[0]!,
			} as const;
			actor.send(staged);
			if (type === "COLLISION") actor.send(staged);
			else if (type === "GAP")
				actor.send({ type: "BATCH_RECEIVED", snapshot: next.snapshot });
			else actor.send({ type });
			expect(actor.getSnapshot().value).toBe(
				type === "ARM_FAILED" || type === "BATCH_TIMEOUT" ? "failed" : "halted",
			);
			expect(actor.getSnapshot().context).toMatchObject({
				batch: null,
				cursor: batch.previous,
			});
		},
	);
});

describe("V3 — journal recovery", () => {
	it.each(["PRESENT", "ABSENT"] as const)(
		"restores uncertain commit from snapshot: %s",
		(proof) => {
			const { batch, next } = paperAbcFixture();
			const actor = start();
			prepare(actor, batch);
			const snapshot = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
			actor.stop();
			const restart = createActor(paperAbcParallelMachine, {
				snapshot,
			}).start();
			restart.send({ type: "COMMIT_UNKNOWN" });
			restart.send({ type: "BATCH_RECEIVED", snapshot: next.snapshot });
			expect(restart.getSnapshot().value).toBe("recovering");
			const cursor = proof === "PRESENT" ? next.previous : batch.previous;
			restart.send({ type: "RECOVER", proof, cursor });
			expect(restart.getSnapshot().context).toMatchObject({
				batch: null,
				cursor,
			});
			restart.send({ type: "BATCH_RECEIVED", snapshot: batch.snapshot });
			expect(restart.getSnapshot().value).toBe(
				proof === "PRESENT" ? "waiting" : "applying",
			);
			if (proof === "ABSENT")
				expect(restart.getSnapshot().context.batch?.receipts).toEqual([]);
		},
	);
	it("restarts from a verified durable cursor without replaying the previous batch", () => {
		const { batch, next } = paperAbcFixture();
		const actor = start(next.previous);
		actor.send({ type: "BATCH_RECEIVED", snapshot: batch.snapshot });
		expect(actor.getSnapshot().value).toBe("waiting");
		prepare(actor, next);
		actor.send({ type: "WINDOW_ENDED" });
		expect(actor.getSnapshot().value).toBe("committing");
		actor.send({ type: "COMMIT_OK" });
		expect(actor.getSnapshot().value).toBe("ended");
		expect(actor.getSnapshot().context.cursor?.close).toBe(next.snapshot.close);
		next.previous.revisions.A++;
		expect(start(next.previous).getSnapshot().value).toBe("failed");
	});
	it.each(["CONFLICT", "PRESENT", "ABSENT"] as const)(
		"halts on partial or mismatched proof: %s",
		(proof) => {
			const { batch, next } = paperAbcFixture();
			const actor = start();
			prepare(actor, batch);
			actor.send({ type: "COMMIT_UNKNOWN" });
			actor.send({
				type: "RECOVER",
				proof,
				cursor: proof === "PRESENT" ? batch.previous : next.previous,
			});
			expect(actor.getSnapshot().value).toBe("halted");
			expect(actor.getSnapshot().context.cursor).toEqual(batch.previous);
		},
	);
	it("STOP during commit first reconciles uncertain writes, then requires RESET", () => {
		const { batch, next } = paperAbcFixture();
		const actor = start();
		prepare(actor, batch);
		actor.send({ type: "STOP" });
		actor.send({ type: "COMMIT_UNKNOWN" });
		actor.send({ type: "RESET" });
		expect(actor.getSnapshot().value).toBe("recovering");
		actor.send({ type: "RECOVER", proof: "PRESENT", cursor: next.previous });
		actor.send({ type: "BATCH_RECEIVED", snapshot: next.snapshot });
		expect(actor.getSnapshot().value).toBe("halted");
		expect(actor.getSnapshot().context.cursor).toEqual(next.previous);
		actor.send({ type: "RESET" });
		expect(actor.getSnapshot().value).toBe("idle");
	});
});
