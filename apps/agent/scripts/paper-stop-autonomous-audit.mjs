// Executed in a fresh, read-only verifier, and on recovery before reclaiming
// ownership. The original process, its Tau caches and its book are not inputs.
import { lstatSync, readFileSync } from "node:fs";
import { isDeepStrictEqual as same } from "node:util";
import {
	replayAutonomousEconomy,
	replayEconomy,
} from "../test/stop-autonomous/early-replay.mjs";
import { createAutonomousEngine } from "./paper-stop-autonomous-engine.mjs";

import {
	digest,
	emptyBook,
	requireProof,
	simulationPlan,
} from "./paper-stop-autonomous-proof.mjs";
import {
	openAutonomousStore,
	validateAutonomousSnapshot,
} from "./paper-stop-autonomous-store.mjs";
import { genesis } from "./paper-stop-autonomous-store-proof.mjs";

export function verifyAutonomousArchive(file, row, segment) {
	const name = `${file}.segment-${segment}.json`,
		info = lstatSync(name);
	requireProof(
		info.isFile() &&
			info.nlink === 1 &&
			(info.mode & 0o777) === 0o600 &&
			info.size <= 256 * 1024 * 1024,
		"INVALID_JOURNAL",
	);
	const copy = JSON.parse(readFileSync(name, "utf8"));
	requireProof(
		digest(copy) === row.payload.archiveHash &&
			copy.head.root === row.payload.root &&
			copy.head.seq === row.seq - 1 &&
			validateAutonomousSnapshot(copy),
	);
}
export function readReplay({ file }, seq) {
	const reader = openAutonomousStore(file, { readOnly: true });
	try {
		const { rows, acks, head } = reader.snapshot();
		requireProof(
			Number.isSafeInteger(seq) &&
				seq > 0 &&
				seq <= rows.length &&
				seq <= acks.length,
			"INCOMPLETE",
		);
		requireProof(
			!["failed", "halted", "ended"].includes(head.state.status),
			"UNCERTAIN",
		);
		let segment = 0;
		for (const row of rows.slice(0, seq))
			if (row.event.type === "RENEW")
				verifyAutonomousArchive(file, row, ++segment);
		const last = rows[seq - 1];
		if (last.event.type === "FINISH")
			requireProof(
				seq === head.seq &&
					last.root === head.root &&
					last.state.status === "verifying",
			);
		return rows
			.slice(0, seq)
			.map(({ seq, root: head, event, state, payload }, i) => {
				const ack = acks[i];
				// In this injected clock the commit and its actual reread have the same
				// logical time. Do not recover that timestamp from the row if it is lost.
				requireProof(
					ack?.seq === seq && ack.root === head && ack.time === event.now,
					"UNCERTAIN",
				);
				return {
					seq,
					head,
					event,
					state,
					payload,
					manifest: state.hash,
					generation: 1,
					ackAt: ack.time,
				};
			});
	} finally {
		reader.close();
	}
}

function init(row) {
	const plan = simulationPlan(row.event.mode);
	requireProof(
		row.event.type === "SIMULATE" &&
			row.event.run === plan.run &&
			same(row.payload, plan) &&
			row.manifest === digest(plan),
		"INVALID_JOURNAL",
	);
	return replayEconomy(createAutonomousEngine());
}
// Keep the injected verifier's entry point simulation-only. A signed follower
// binds the first row to its private reference before starting a fresh engine;
// all subsequent native calculations use the same implementation.
export async function replayStep(previous, row) {
	requireProof(!previous || previous.control.simulated, "INVALID_JOURNAL");
	return replay(previous ?? init(row), row);
}
export function replaySignedStep(previous, row, binding) {
	const { event, payload, seq, head, state } = row;
	requireProof(
		state.simulated === false &&
			state.mode === "DAY" &&
			state.hash === binding.event.manifest.hash &&
			state.run === binding.event.manifest.run,
		"INVALID_JOURNAL",
	);
	if (previous) {
		requireProof(
			previous.control.simulated === false && event.type !== "ARM",
			"INVALID_JOURNAL",
		);
		return replay(previous, row);
	}
	requireProof(
		seq === 1 &&
			event.type === "ARM" &&
			event.authenticated === true &&
			state.code === "ARMED" &&
			state.bookHash === emptyBook &&
			same(event, binding.event) &&
			same(payload, binding.payload) &&
			digest([genesis().root, seq, binding.event, state, binding.payload]) ===
				head,
		"INVALID_JOURNAL",
	);
	return {
		state: {
			...replayEconomy(createAutonomousEngine()),
			seq,
			head,
			control: state,
		},
		head,
		bookHash: emptyBook,
		published: false,
		complete: false,
	};
}
async function replay(ctx, row) {
	try {
		return await replayAutonomousEconomy(ctx, row);
	} catch (error) {
		await ctx.engine.close();
		throw error;
	}
}
