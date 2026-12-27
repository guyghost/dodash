import {
	autonomousPolicy,
	autonomousQualificationOwner as owner,
} from "@dodash/models";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createEngineClient } from "./engine.mjs";
import { qualificationEconomy } from "./qualification-inputs.mjs";
import { replayQualification } from "./qualification-journal.mjs";
import { check, decode, endpoint } from "./wire.mjs";

export {
	qualificationBatch,
	qualificationQuote,
} from "./qualification-inputs.mjs";
export const qualificationIdentity = () => ({
	owner,
	run: owner,
	manifestHash: digest(autonomousPolicy),
	generation: 1,
});

// Keep the bytes consumed by the existing bounded client. Do not fork the body
// (an unconsumed tee can buffer unboundedly), or infer an ACK from its headers.
function capture({ body, status, redirected, headers }, parts) {
	const reader = body.getReader();
	const tap = {
		async read() {
			const chunk = await reader.read();
			if (!chunk.done) parts.push(chunk.value);
			return chunk;
		},
		cancel: () => reader.cancel(),
		releaseLock: () => reader.releaseLock(),
	};
	return { status, redirected, headers, body: { getReader: () => tap } };
}
function archivedResponse(envelope) {
	return {
		status: 200,
		redirected: false,
		headers: new Map([["content-type", "application/json"]]),
		body: new Blob([JSON.stringify(envelope)]).stream(),
	};
}

// Rebuild the private client from zero. The replay transport has no reference
// to the live port. Only a fully matched prefix may release the next dispatch.
async function restore({ state, rows, root }, live) {
	const proof = replayQualification(rows);
	check(
		((!live && root === undefined) || proof.root === root) &&
			digest(proof.state) === digest(state) &&
			state.pending === null,
	);
	const binding = qualificationIdentity();
	const economy = qualificationEconomy();
	const pairs = rows.filter(
		({ event }) => event.type === "RESERVE" || event.type === "ACK",
	);
	check(pairs.length === 2 * state.seq);
	let cursor = 0;
	async function replay(url, { body }) {
		const frame = pairs[cursor++],
			ack = pairs[cursor++];
		check(
			url === endpoint &&
				frame?.event.type === "RESERVE" &&
				ack?.event.type === "ACK" &&
				JSON.stringify(frame.payload) === body,
		);
		return archivedResponse(ack.payload);
	}
	let transport = replay;
	const client = createEngineClient({
		...binding,
		request: (url, init) => transport(url, init),
		destroy: async () => {},
	});
	for (let seq = 1; seq <= state.seq; seq++) {
		// An archived request mismatch is a proof contradiction, not an
		// uncertain transport failure. This loop cannot access the port.
		const book = await economy.advance(client, seq).catch(() => {
			throw Error("MISMATCH");
		});
		check(
			cursor === 2 * seq && digest(book) === pairs[cursor - 1].event.bookHash,
		);
	}
	check(client.matches({ ...state, hash: binding.manifestHash }));
	if (state.seq)
		check(
			digest(client.parent()) === state.bookHash &&
				digest(economy.result().book) === state.bookHash,
		);
	if (!live) return economy.result();
	transport = live.request;
	await live.run(client, economy);
}

export async function replayQualificationArchive(snapshot) {
	const { phase, seq } = snapshot.state;
	check(
		(seq === 4 && ["checkpoint", "running"].includes(phase)) ||
			(seq === 8 && ["sealed", "ended"].includes(phase)),
	);
	return restore(snapshot);
}

export async function runQualificationSegment({ journal, port, now, signal }) {
	const snapshot = journal.read();
	const { state } = snapshot;
	check(
		state.phase === "running" &&
			((state.seq === 0 && state.code === "READY") ||
				(state.seq === 4 && state.code === "RESUMED")),
		"INVALID_PROOF",
	);
	let last = state.at,
		until = state.probeAt + 300000;
	function guard() {
		check(!signal.aborted, "STOP");
		const at = now();
		check(Number.isSafeInteger(at) && at >= last, "INVALID_TIME");
		check(at < until, "EXPIRED");
		last = at;
		return at;
	}
	guard();
	let frame,
		parts,
		active = false;
	async function request(url, init) {
		check(url === endpoint && !active);
		active = true;
		frame = JSON.parse(init.body);
		const {
			seq,
			kind,
			generation,
			revision,
			parentHash,
			digest: requestHash,
		} = frame;
		const at = guard();
		until = Math.min(until, at + (kind === "CANDIDATE" ? 50000 : 2000));
		const confirmed = await journal.append(
			{
				type: "RESERVE",
				at,
				seq,
				kind,
				generation,
				revision,
				parentHash,
				requestHash,
			},
			frame,
		);
		check(
			confirmed.state.phase === "pending" &&
				confirmed.state.pending?.requestHash === requestHash &&
				JSON.stringify(confirmed.rows.at(-1).payload) === init.body,
			"UNCERTAIN",
		);
		parts = [];
		guard();
		init.signal.throwIfAborted();
		return capture(await port.request(url, init), parts);
	}
	async function run(client, economy) {
		check(journal.read().root === snapshot.root, "UNCERTAIN");
		guard();
		// close only cancels this client. The independent supervisor owns the
		// durable veto and container destruction, including on an uncertain POST.
		const abort = () => {
			void client.close();
		};
		signal.addEventListener("abort", abort, { once: true });
		try {
			for (let seq = state.seq + 1; seq <= state.seq + 4; seq++) {
				guard();
				const book = await economy.advance(client, seq);
				const envelope = decode(await new Blob(parts).arrayBuffer());
				check(
					active &&
						frame.seq === seq &&
						envelope.seq === seq &&
						envelope.requestHash === frame.digest &&
						envelope.code === null,
				);
				const ack = {
					type: "ACK",
					seq,
					requestHash: frame.digest,
					responseHash: envelope.digest,
					bookHash: digest(book),
					sale: seq === 6,
					at: guard(),
				};
				const next = await journal.append(ack, envelope);
				const expected =
					seq === 4 ? "checkpoint" : seq === 8 ? "sealed" : "running";
				check(
					next.state.phase === expected &&
						next.state.seq === seq &&
						next.rows.at(-1).payload.digest === envelope.digest &&
						client.matches({ ...next.state, hash: frame.manifestHash }),
					"UNCERTAIN",
				);
				until = state.probeAt + 300000;
				guard();
				active = false;
			}
		} catch (error) {
			// The client deliberately masks errors thrown by request(). Check
			// our own clock/veto once more before reporting an uncertain send.
			guard();
			if (error?.message === "INVALID_SETTLEMENT") throw Error("MISMATCH");
			throw error;
		} finally {
			signal.removeEventListener("abort", abort);
		}
	}
	await restore(snapshot, { request, run });
}
