import { Buffer } from "node:buffer";
import type { PaperHoldoutStudy } from "@dodash/models";
import {
	encode,
	isAutomaticWindow,
	proofFor,
	SourceUnavailable,
} from "./holdout-proof.js";

export { SourceUnavailable };

// JSONL v1 : en-tête canonique, octets des données, octets du manifeste.
const header = (study: PaperHoldoutStudy, simulation: boolean) =>
	encode({ version: 1, study, simulation });

export async function captureEnvelope(
	study: PaperHoldoutStudy,
	fetcher: typeof fetch,
	beforeRequest: () => void,
	simulation: boolean,
): Promise<Uint8Array> {
	if (
		typeof fetcher !== "function" ||
		typeof beforeRequest !== "function" ||
		simulation === (fetcher === globalThis.fetch)
	)
		throw new Error("INPUT");
	const format = proofFor(study, simulation);
	const fetchedAt = simulation ? format.grid.endAt : Date.now();
	const guard = () => {
		beforeRequest();
		if (!simulation && !isAutomaticWindow(study, Date.now()))
			throw new SourceUnavailable("WINDOW");
	};
	const { data, proof } = await format.collect(fetchedAt, fetcher, guard);
	return Buffer.concat([header(study, simulation), data, encode(proof)]);
}

export function unpackEnvelope(
	study: PaperHoldoutStudy,
	bytes: Uint8Array,
	now: number,
	simulation: boolean,
) {
	const format = proofFor(study, simulation);
	const expected = header(study, simulation);
	const raw = Buffer.from(bytes);
	const split = raw.indexOf(10, expected.length);
	if (!raw.subarray(0, expected.length).equals(expected) || split < 0)
		throw new Error("INPUT");
	const data = raw.subarray(expected.length, split + 1);
	const manifest = raw.subarray(split + 1);
	const { sha256, fetchedAt } = format.verify(data, manifest, now);
	if (!isAutomaticWindow(study, fetchedAt)) throw new Error("INPUT");
	return { format, data, manifest, sha256 };
}

export function verifyEnvelope(
	study: PaperHoldoutStudy,
	bytes: Uint8Array,
	now: number,
	simulation: boolean,
): string {
	return unpackEnvelope(study, bytes, now, simulation).sha256;
}
