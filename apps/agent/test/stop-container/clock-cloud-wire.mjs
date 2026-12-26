import { createHash } from "node:crypto";

export const genesis = "0".repeat(64);
export function frameDigest({ session, bootId, seq, previous, kind, data }) {
	return createHash("sha256")
		.update(JSON.stringify([session, bootId, seq, previous, kind, data]))
		.digest("hex");
}
export function makeFrame(session, bootId, seq, previous, kind, data) {
	const frame = { session, bootId, seq, previous, kind, data };
	return { ...frame, digest: frameDigest(frame) };
}

// One response in flight. Only the matching request from the durable side
// releases the calculation; there is no resend, even when an ACK is lost.
export function createClockCloudChannel(session, bootId) {
	return channel(session, bootId, false);
}
export function createClockCheckpointChannel(bootId) {
	return channel("P2.1x-v1", bootId, true);
}
function channel(session, bootId, receipts) {
	let seq = 0,
		previous = genesis,
		buffer,
		reader,
		pending,
		closed = false;
	const acks = [];
	function abort() {
		closed = true;
		const error = Error("UNCERTAIN");
		pending?.reject(error);
		reader?.reject(error);
		pending = reader = buffer = undefined;
	}
	function check(ok) {
		if (!ok) {
			abort();
			throw Error("INVALID_SEQUENCE");
		}
	}
	function emit(kind, data) {
		check(!closed && !buffer && !pending);
		const frame = makeFrame(session, bootId, ++seq, previous, kind, data);
		previous = frame.digest;
		if (reader) {
			reader.resolve(frame);
			reader = undefined;
		} else buffer = frame;
	}
	return {
		mirror(kind, data) {
			check(seq < 249 && kind === (seq === 0 ? "PREFIX" : "RELAY"));
			const start = process.hrtime.bigint();
			emit(kind, data);
			pending = { ...Promise.withResolvers(), start };
			return pending.promise;
		},
		next() {
			check(!reader && (!closed || buffer));
			if (buffer) {
				const frame = buffer;
				buffer = undefined;
				return Promise.resolve(frame);
			}
			check(!pending);
			reader = Promise.withResolvers();
			return reader.promise;
		},
		ack(value) {
			check(
				!closed &&
					!buffer &&
					pending &&
					JSON.stringify(value) ===
						JSON.stringify({ session, bootId, seq, digest: previous }),
			);
			// The injected fixture advances only at virtual wakes and deliveries.
			// Do not splice host latency into that virtual timeline.
			acks.push(
				session === "P2.1x-injected-v1"
					? 0
					: Number((process.hrtime.bigint() - pending.start) / 1000000n),
			);
			// UTC receipt time is sampled only after the actual matching ACK. It
			// neither substitutes for the monotonic duration nor enters the frame.
			pending.resolve(
				receipts
					? Object.freeze({
							session,
							bootId,
							seq,
							digest: previous,
							ackAt: Date.now(),
						})
					: undefined,
			);
			pending = undefined;
		},
		seal(trace) {
			check(seq === 249 && acks.length === 249);
			emit("SEAL", { trace, acks });
			closed = true;
		},
		abort,
	};
}
