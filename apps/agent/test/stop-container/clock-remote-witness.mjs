import { digest } from "./clock-cloud-validate.mjs";
import { genesis } from "./clock-cloud-wire.mjs";

// The profile and boot are fixed before the Node process emits the prefix.
// A checksum of the transport frame is not a checksum of the financial book.
export function checkpointBinding(
	{ object, at, version, image, bootId },
	session,
) {
	return {
		manifest: digest([object, at, version, image, bootId, session]),
		generation: 1,
		root: genesis,
	};
}
export function checkpointTip(frame, ackAt) {
	const {
		seq,
		digest: head,
		data: { event },
	} = frame;
	const bookHash = seq === 2 ? digest(event.step.book) : event.hash;
	return { seq, head, bookHash, ackAt };
}
export function makeRemoteCheckpoint(identity, frames, times) {
	const {
		openedAt,
		startAckAt,
		checkpointAt,
		publishAckAt,
		freezeAt,
		checkedAt,
		verifiedAt,
	} = times;
	return {
		manifest: checkpointBinding(identity, frames[0].session).manifest,
		openedAt,
		prefix: checkpointTip(frames[1], startAckAt),
		checkpointAt,
		frozen: checkpointTip(frames[247], publishAckAt),
		freezeAt,
		checkedAt,
		verifiedAt,
		verifiedDigest: frames[248].digest,
	};
}
// Called only after the cloud store has validated every frame, seal and ACK.
export function validateRemoteCheckpoint(checkpoint, identity, proof) {
	try {
		const { frames, seal, state, runtime, session } = proof;
		const { at, bootId, object } = identity;
		const { openedAt, checkpointAt, freezeAt, checkedAt, verifiedAt } =
			checkpoint;
		const startAckAt = checkpoint.prefix.ackAt,
			publishAckAt = checkpoint.frozen.ackAt;
		const timeline = [
			at,
			startAckAt,
			openedAt,
			checkpointAt,
			publishAckAt,
			freezeAt,
			checkedAt,
			verifiedAt,
		];
		const expected = makeRemoteCheckpoint(identity, frames, {
			openedAt,
			startAckAt,
			checkpointAt,
			publishAckAt,
			freezeAt,
			checkedAt,
			verifiedAt,
		});
		if (
			object === "P2.1y2-v1" &&
			session === "P2.1x-v1" &&
			state.mode === "WALL" &&
			["sealed", "ended"].includes(state.status) &&
			runtime.bootId === bootId &&
			state.bootId === bootId &&
			frames.length === 249 &&
			frames[1].data.event.type === "START" &&
			frames[247].data.event.type === "PUBLISH" &&
			frames[248].data.event.type === "VERIFIED" &&
			frames[248].data.event.hash === expected.frozen.bookHash &&
			seal.previous === expected.verifiedDigest &&
			seal.digest === state.digest &&
			timeline.every(
				(v, i) => Number.isSafeInteger(v) && (!i || v >= timeline[i - 1]),
			) &&
			verifiedAt < at + 810000 &&
			JSON.stringify(checkpoint) === JSON.stringify(expected)
		)
			return true;
	} catch {
		/* Missing evidence is never a successful checkpoint. */
	}
	throw Error("INVALID_PROOF");
}
