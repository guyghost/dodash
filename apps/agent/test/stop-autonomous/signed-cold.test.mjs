import { STOP_DAY as grid, resolvePaperStopAutonomous } from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import { replayStep } from "../../scripts/paper-stop-autonomous-audit.mjs";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import { autonomousCandles } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { autonomousBatch } from "../../scripts/paper-stop-autonomous-market.mjs";
import {
	digest,
	projectPositions,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { genesis } from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { createReleaseControl } from "./control.mjs";
import { boundedRelease, withinRelease } from "./control-limit.mjs";
import { createJournalStorage } from "./journal-node.mjs";
import { consumeSignedDayGrant } from "./signed-admission.mjs";
import {
	coldSignedReplay,
	createSignedAudit,
	createSignedDayAudit,
	isSignedVerifier,
	recoverSignedRuntime,
} from "./signed-cold.mjs";
import { signedDossier } from "./signed-dossier.mjs";
import {
	createSignedJournal,
	validateSignedSnapshot,
} from "./signed-journal.mjs";
import { matchSignedPrefix } from "./signed-replay.mjs";

function grant(now) {
	const { admission, input, actor } = signedDossier(now);
	onTestFinished(() => actor.stop());
	return consumeSignedDayGrant(admission.admit(input));
}
async function open() {
	let at = grid.startAt - 1;
	const now = () => at;
	const storage = createJournalStorage();
	onTestFinished(() => {
		storage.close();
		vi.restoreAllMocks();
	});
	const binding = grant(now),
		owner = binding.event.manifest.owner;
	const journal = createSignedJournal(storage, { binding, now, owner });
	const first = await journal.arm();
	return {
		binding,
		now,
		storage,
		journal,
		owner,
		first,
		advance(value) {
			at = value;
		},
	};
}
function follow(journal, binding) {
	const audit = createSignedAudit(journal, binding);
	onTestFinished(audit.close);
	return audit;
}

it("V6: an earlier snapshot must match the final scan at its exact head and ACK seal", async () => {
	const { journal, first, advance, now } = await open();
	const { ackRoot } = journal.snapshot();
	const prefix = {
		head: first,
		ackSeq: first.seq,
		ackRoot,
		time: first.state.lastAt,
	};
	advance(now() + 1);
	await journal.renew(first, now() + 300000);
	const copy = journal.snapshot();
	matchSignedPrefix(copy, prefix);
	for (const mutate of [
		(x) => x.head.state.generation++,
		(x) => x.ackSeq++,
		(x) => x.time++,
		(x) => (x.ackRoot = copy.ackRoot),
		(x) => (x.head.root = copy.head.root),
	]) {
		const changed = structuredClone(prefix);
		mutate(changed);
		expect(() => matchSignedPrefix(copy, changed)).toThrow("MISMATCH");
	}
	copy.acks[0].time++;
	expect(() => matchSignedPrefix(copy, prefix)).toThrow();
});

it("V6: a diagnostic FINISH or an unready or discarded queue cannot issue a proof", async () => {
	const { journal, binding, now } = await open();
	const copy = journal.snapshot();
	copy.head.state.status = "verifying";
	await expect(
		coldSignedReplay(
			{ allocation: journal.allocation, verifyReplay: (fn) => fn(copy) },
			binding,
		),
	).rejects.toThrow("INCOMPLETE");
	const fail = vi.fn();
	const audit = createSignedDayAudit(journal, binding, now, fail);
	await expect(audit.cold(new AbortController().signal)).rejects.toThrow(
		"INCOMPLETE",
	);
	expect(fail).toHaveBeenCalledWith("INCOMPLETE");
	await audit.close();
	await expect(audit.checkpoint(journal.guard())).rejects.toThrow();
	expect(() => createSignedDayAudit(journal, binding, now, fail)).toThrow(
		"INVALID_CONFIG",
	);
});

it("V6: expiry during synchronous validation and late completion cannot extend a release", async () => {
	let late;
	const clock = vi.spyOn(performance, "now").mockReturnValue(10);
	try {
		await boundedRelease(120000, async (signal) => {
			late = signal;
			expect(withinRelease(signal)).toBe(true);
			clock.mockReturnValue(120010);
			expect(signal.aborted).toBe(false);
			expect(withinRelease(signal)).toBe(false);
		});
		clock.mockReturnValue(11);
		expect(withinRelease(late)).toBe(false);
		expect(withinRelease(new AbortController().signal)).toBe(false);
	} finally {
		clock.mockRestore();
	}
});

it("V2: independently pinned ARM, ACK chain, no simulation crossover or second grant", async () => {
	const { binding, journal, first, now } = await open();
	const audit = follow(journal, binding);
	const early = audit.checkpoint(first);
	expect(await audit.flush()).toEqual(await early);
	await audit.close();
	const { ackRoot } = journal.snapshot();
	expect(await audit.cold()).toEqual({ ...(await early), ackRoot });
	await expect(replayStep(null, journal.confirmedRow(1).row)).rejects.toThrow();
	await expect(
		coldSignedReplay(journal, structuredClone(binding)),
	).rejects.toThrow("INVALID_CONFIG");
	await expect(coldSignedReplay(journal, grant(now))).rejects.toThrow();
	await expect(journal.verifyReplay(async () => true)).rejects.toThrow(
		"INVALID_CONFIG",
	);
	await expect(journal.recover(now(), async () => true)).rejects.toThrow(
		"INVALID_CONFIG",
	);
	await expect(
		coldSignedReplay(journal, binding, AbortSignal.abort()),
	).rejects.toThrow();
});

it("V2: verifier identity is bound to the exact operation, journal and lifetime", async () => {
	const { journal, binding } = await open();
	let saved;
	const wrapper = {
		allocation: journal.allocation,
		async verifyReplay(fn) {
			saved = fn;
			expect(isSignedVerifier(fn, wrapper, "verifyReplay")).toBe(true);
			expect(isSignedVerifier(fn, wrapper, "recover")).toBe(false);
			expect(isSignedVerifier(fn, journal, "verifyReplay")).toBe(false);
			return journal.verifyReplay(fn);
		},
	};
	await expect(coldSignedReplay(wrapper, binding)).rejects.toThrow(
		"INVALID_CONFIG",
	);
	expect(isSignedVerifier(saved, wrapper, "verifyReplay")).toBe(false);
});

it("V2: refuses omitted or rewritten acknowledgements, allocation and owner generation before economic replay", async () => {
	const { journal, binding, first } = await open();
	for (const corrupt of [
		(x) => x.acks.pop(),
		(x) => x.acks[0].time++,
		(x) => (x.ackRoot = "f".repeat(64)),
		(x) => (x.rows[0].state.owner = "other"),
		(x) => x.rows[0].state.generation++,
		(x) => x.rows[0].payload.allocation.unitsPerMinute--,
	]) {
		const copy = journal.snapshot();
		corrupt(copy);
		await expect(
			coldSignedReplay(
				{ allocation: journal.allocation, verifyReplay: (fn) => fn(copy) },
				binding,
			),
		).rejects.toThrow();
	}
	for (const corrupt of [
		(x) => x.ack.time++,
		(x) => x.row.state.generation++,
		(x) => (x.row.event.type = "SIMULATE"),
		(x) => (x.row.payload.challenge = "0".repeat(64)),
	]) {
		const entry = journal.confirmedRow(1);
		corrupt(entry);
		const audit = follow(
			{ allocation: journal.allocation, confirmedRow: () => entry },
			binding,
		);
		await expect(audit.checkpoint(first)).rejects.toThrow();
	}
});

it("V2/V4: incremental and cold C1 recomputation, then native recovery on a confirmed WAITING slice", async () => {
	const { journal, binding, first, storage, owner, now, advance } =
		await open();
	const audit = follow(journal, binding);
	await audit.checkpoint(first);
	advance(grid.startAt + 200000);
	await journal.renew(first, now() + 300000);
	advance(grid.firstDueAt);
	const control = createReleaseControl({
		storage,
		read: journal.projection,
		now,
	});
	const engine = createAutonomousEngine();
	onTestFinished(() => engine.close());
	const send = (event, payload) =>
		journal.append({ ...event, owner, now: now() }, payload);
	const result = await control.slice(1, async () => {
		const raw = autonomousCandles(grid.startAt, 1);
		const event = { type: "RESERVE", revision: 1, owner, now: now() };
		const { inFlight } = resolvePaperStopAutonomous(
			journal.guard().state,
			event,
		);
		await journal.reserveGroup([event], inFlight);
		for (const [i, productId] of grid.products.entries())
			await send(
				{
					type: "RESULT",
					productId,
					revision: 1,
					ok: true,
					sentAt: now(),
					receivedAt: now(),
				},
				{ raw: raw[i] },
			);
		const batch = autonomousBatch(grid.startAt, 1, raw);
		const {
			state: { token },
		} = await send({ type: "GRID_VERIFIED", revision: 1, hash: digest(batch) });
		const step = await engine.candidate(batch);
		await send(
			{ type: "CANDIDATE", token, hash: digest(step), deliveredAt: now() },
			{ step },
		);
		const book = await engine.publish(step);
		await send(
			{
				type: "PUBLISH",
				token,
				positions: projectPositions(book),
				hash: digest(book),
				merged: false,
				decidedAt: now(),
			},
			{ book },
		);
		return now() + 60000;
	});
	expect(result).toBe("SCHEDULED");
	await engine.close();
	const head = journal.guard();
	expect(head.state).toMatchObject({
		revision: 1,
		generation: 2,
		simulated: false,
	});
	const early = await audit.checkpoint(head);
	await audit.close();
	expect(await audit.cold()).toEqual({
		...early,
		ackRoot: journal.snapshot().ackRoot,
	});
	// A valid control chain alone is insufficient: recalculate every digest
	// around a substituted publication, then require native replay to reject it.
	const copy = journal.snapshot();
	const last = copy.rows.at(-1);
	last.payload.book.pockets["BTC-USD"].portfolio.cash++;
	last.event.hash = digest(last.payload.book);
	last.state.bookHash = last.event.hash;
	last.root = digest([
		copy.rows.at(-2).root,
		last.seq,
		last.event,
		last.state,
		last.payload,
	]);
	copy.head.root = last.root;
	copy.head.state = last.state;
	copy.acks.at(-1).root = last.root;
	copy.ackRoot = copy.acks.reduce(
		(prior, a) => digest([prior, a.seq, a.root, a.time]),
		genesis().root,
	);
	expect(validateSignedSnapshot(copy, binding)).toBe(true);
	await expect(
		coldSignedReplay(
			{ allocation: journal.allocation, verifyReplay: (fn) => fn(copy) },
			binding,
		),
	).rejects.toThrow("MISMATCH");
	const successor = createSignedJournal(storage, {
		binding,
		now,
		owner: "second",
	});
	const restored = await recoverSignedRuntime(successor, binding, now());
	onTestFinished(() => restored.engine.close());
	expect(restored.control).toMatchObject({
		code: "RECOVERED",
		generation: 3,
		owner: "second",
		bookHash: early.bookHash,
	});
	expect(digest(restored.engine.parent())).toBe(early.bookHash);
	expect(restored.head).toBe(successor.guard().root);
	expect(() => journal.guard()).toThrow("CONFLICT");
}, 60000);
