import {
	createAutonomousLinkActor,
	initialAutonomousNetwork,
	inspectAutonomousNetwork,
	resolveAutonomousNetwork,
	STOP_DAY,
} from "@dodash/models";
import {
	decodeAutonomousMarketBytes,
	validateAutonomousMarketResult,
} from "../../scripts/paper-stop-autonomous-market.mjs";
import {
	requireProof as check,
	digest,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { postLink } from "./link-tls.mjs";
import {
	decodeReply,
	encodeCommand,
	linkGroupHash,
	linkKeyHash,
	normalizeLinkCode,
} from "./link-wire.mjs";
import { syntheticNetwork } from "./network-fixture.mjs";

// The only source of admission data is the local fixture. No configuration
// switch promotes this client to a real route or to an armed session.
export function createLinkClient({
	identity: input,
	client,
	port,
	peerHash,
	now,
	skewMs,
	watchUntil,
}) {
	encodeCommand(input, { type: "STOP", code: "STOP" });
	const identity = Object.freeze({ ...input });
	const credentials = Object.freeze({ ...client });
	const { proof, target, observe } = syntheticNetwork(skewMs);
	const at = now();
	const { allocation } = inspectAutonomousNetwork(proof, target, observe(), at);
	check(allocation && identity.routeHash === proof.routeHash, "BUDGET");
	const actor = createAutonomousLinkActor().start();
	const inspect = () => actor.getSnapshot().context.control;
	const emit = (event) => {
		actor.send(event);
		return inspect();
	};
	const opened = emit({
		type: "OPEN",
		profile: "LINK_LOCAL_V1",
		...identity,
		targetHash: digest(target),
		peerHash,
		leaseUntil: allocation.leaseUntil,
		watchUntil,
		now: at,
	});
	if (opened.phase !== "ready") {
		actor.stop();
		throw Error(opened.code);
	}
	const controller = new AbortController();
	let closing,
		groupHash,
		remoteCode = null;
	async function exchange(body, signal) {
		const command = encodeCommand(identity, body);
		const reply = await postLink(credentials, port, command, signal);
		const result = decodeReply(identity, command, reply);
		if (result.type === "ERROR") throw Error(result.code);
		return result;
	}
	// Synchronous veto for the existing market port. Never depend on its already
	// cancelled signal for the independent, bounded STOP handshake.
	async function finish(code) {
		try {
			const ack = await exchange(
				{ type: "STOP", code },
				AbortSignal.timeout(2000),
			);
			check(ack.type === "STOPPED");
			remoteCode = ack.code;
		} catch {
			remoteCode = null;
		}
		const state = emit({
			type: remoteCode === null ? "TIMEOUT" : "STOPPED",
			now: inspect().at,
		});
		actor.stop();
		return { ...state, remoteCode };
	}
	function stop(input = "STOP") {
		if (!closing) {
			const code = normalizeLinkCode(input);
			const { at, phase } = inspect();
			if (phase !== "stopping") {
				const halt = [
					"STOP",
					"RATE_LIMIT",
					"WATCH_LOST",
					"BUDGET",
					"UNCERTAIN",
					"INCOMPLETE",
				].includes(code);
				emit(halt ? { type: code, now: at } : { type: "FAIL", code, now: at });
			}
			closing = finish(inspect().reason ?? code);
			controller.abort();
		}
		return inspect().reason;
	}
	function step(event, code) {
		check(!closing, inspect().reason ?? "UNCERTAIN");
		const s = emit(event);
		check(s.code === code && s.reason === null, s.reason ?? "MISMATCH");
	}
	async function reserve(group) {
		try {
			const hash = linkGroupHash(group);
			step(
				{
					type: "RESERVE",
					now: now(),
					groupHash: hash,
					keys: group.map(linkKeyHash),
				},
				"RESERVING",
			);
			const reply = await exchange(
				{ type: "RESERVE", group },
				controller.signal,
			);
			check(reply.type === "RESERVED" && reply.groupHash === hash);
			step({ type: "RESERVED", groupHash: hash, now: now() }, "RESERVED");
			groupHash = hash;
		} catch (error) {
			throw Error(stop(error.message));
		}
	}
	async function read(attempt, signal) {
		const cancel = () => stop();
		try {
			if (signal.aborted) cancel();
			signal.addEventListener("abort", cancel, { once: true });
			const keyHash = linkKeyHash(attempt),
				dispatchedAt = now();
			step({ type: "READ", keyHash, now: dispatchedAt }, "READ");
			const { run, routeHash } = proof;
			const reserved = resolveAutonomousNetwork(initialAutonomousNetwork(), {
				type: "OPEN",
				now: dispatchedAt,
				attempt,
				run,
				routeHash,
				keyHash,
			});
			const pending = resolveAutonomousNetwork(reserved, {
				type: "DISPATCH",
				keyHash,
				now: dispatchedAt,
			});
			check(pending.phase === "pending", pending.code);
			const reply = await exchange(
				{ type: "READ", groupHash, attempt, dispatchedAt },
				controller.signal,
			);
			const receivedAt = now();
			check(reply.type === "RECEIVED" && reply.keyHash === keyHash);
			const { sentAt, bytes } = reply;
			const result = resolveAutonomousNetwork(pending, {
				type: "RESULT",
				now: receivedAt,
				keyHash,
				routeHash,
				sentAt,
				skewMs,
			});
			check(result.phase === "ended", result.code);
			const { earliestAt, latestAt } = result;
			validateAutonomousMarketResult(STOP_DAY.startAt, attempt, {
				slotAt: attempt.slotAt,
				productId: attempt.productId,
				receivedAt,
				sentAt: latestAt,
				raw: decodeAutonomousMarketBytes(bytes),
			});
			step({ type: "RECEIVED", keyHash, now: receivedAt }, "RECEIVED");
			return {
				response: {
					status: 200,
					redirected: false,
					body: new Blob([bytes]).stream(),
				},
				sentAt,
				earliestAt,
				latestAt,
				receivedAt,
			};
		} catch (error) {
			throw Error(stop(error.message));
		} finally {
			signal.removeEventListener("abort", cancel);
		}
	}
	return Object.freeze({
		allocation,
		reserve,
		read,
		stop,
		inspect,
		async close() {
			stop();
			return closing;
		},
	});
}
