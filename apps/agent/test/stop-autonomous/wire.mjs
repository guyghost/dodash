import { autonomousPolicy as policy, STOP_DAY } from "@dodash/models";
import {
	digest,
	emptyBook,
	projectPositions,
} from "../../scripts/paper-stop-autonomous-proof.mjs";

export const limit = 1024 * 1024;
export const endpoint = "http://engine/v1";
export const check = (ok, code = "MISMATCH") => {
	if (!ok) throw Error(code);
};
const id = (v) =>
	typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const hash = (v) =>
	typeof v === "string" && /^[a-f0-9]{64}$/.test(v) && v !== emptyBook;
const policyHash = digest(policy);
export function identity({
	run,
	owner,
	manifestHash,
	profile = policy.numericProfile,
}) {
	check(
		id(run) &&
			(run === "PAPER-C-20270131-v1" || run.startsWith("SIM-")) &&
			id(owner) &&
			hash(manifestHash) &&
			profile === policy.numericProfile,
		"INVALID_CONFIG",
	);
	return { run, owner, manifestHash, profile, policyHash };
}

// Both ends derive the next request independently. Sequence counts dispatches,
// not completions: a BOOK may finish before an earlier CANDIDATE. A late sale
// advances the live head but cannot reparent that close's native calculation.
export function wireHead(binding, generation) {
	check(
		Number.isSafeInteger(generation) &&
			generation > 0 &&
			generation < Number.MAX_SAFE_INTEGER - policy.maxL2Reads - STOP_DAY.count,
		"INVALID_CONFIG",
	);
	let seq = 0,
		prior = null,
		current = null,
		pending = null,
		computing = false,
		writing = false,
		observing = false,
		books = 0;
	function reserve(kind, data) {
		const revision = (prior?.book.revision ?? 0) + Number(kind !== "BOOK");
		check(!writing && !observing && revision <= STOP_DAY.count, "INVALID_STEP");
		if (kind === "CANDIDATE") {
			check(
				!pending && !computing && Number.isSafeInteger(data?.close),
				"INVALID_STEP",
			);
			if (!binding.run.startsWith("SIM-"))
				check(
					data.close === STOP_DAY.startAt + revision * policy.intervalMs,
					"INVALID_TIME",
				);
			computing = true;
		} else if (kind === "BOOK") {
			check(
				current &&
					++books <= policy.maxL2Reads &&
					policy.products.includes(data?.productId) &&
					Object.keys(data).length === 5,
				"INVALID_SOURCE",
			);
			if (computing || pending)
				check(
					data.receivedAt >= current.book.closeAt + policy.intervalMs,
					"INVALID_TIME",
				);
			observing = true;
		} else {
			check(kind === "PUBLISH" && pending && data === pending.stepHash);
			writing = true;
		}
		const head = kind === "CANDIDATE" ? prior : current;
		const frame = {
			...binding,
			seq: ++seq,
			generation: head?.generation ?? generation,
			parentHash: head?.hash ?? emptyBook,
			revision,
			kind,
			data,
		};
		return { ...frame, digest: digest(frame) };
	}
	function advance(book) {
		projectPositions(book);
		current = {
			book: structuredClone(book),
			generation: ++generation,
			hash: digest(book),
		};
	}
	function accept({ kind, data, revision }, value) {
		const book = kind === "PUBLISH" ? value : value?.book;
		check(book?.revision === revision);
		if (kind === "CANDIDATE") {
			check(
				book.closeAt === data.close &&
					value.decisions?.length === policy.products.length &&
					policy.products.every(
						(productId, i) =>
							value.decisions[i].productId === productId &&
							value.decisions[i].closeAt === data.close,
					) &&
					Array.isArray(value.operations) &&
					Array.isArray(value.omissions),
			);
			projectPositions(book);
			pending = {
				stepHash: digest(value),
				bookHash: digest(book),
				closeAt: book.closeAt,
			};
			computing = false;
		} else if (kind === "BOOK") {
			check(book.closeAt === current.book.closeAt);
			if (value.fill === null) check(digest(book) === current.hash);
			else {
				check(
					value.fill?.productId === data.productId &&
						value.fill.lastTradeAt === data.receivedAt &&
						book.pockets[data.productId].portfolio.positionQuantity === 0,
					"INVALID_SETTLEMENT",
				);
				advance(book);
				if (data.receivedAt < book.closeAt + policy.intervalMs) prior = current;
			}
			observing = false;
		} else {
			check(
				book.closeAt === pending.closeAt &&
					(prior !== current || digest(book) === pending.bookHash),
			);
			advance(book);
			prior = current;
			pending = null;
			writing = false;
		}
	}
	return {
		reserve,
		accept,
		unchanged(value) {
			check(
				current &&
					value?.unchanged === current.hash &&
					Object.keys(value).length === 1,
			);
			return { book: structuredClone(current.book), fill: null };
		},
		matches(state) {
			return (
				!writing &&
				!observing &&
				state?.run === binding.run &&
				state.owner === binding.owner &&
				state.hash === binding.manifestHash &&
				state.generation === generation &&
				state.bookHash === (current?.hash ?? emptyBook) &&
				state.revision === (current?.book.revision ?? 0)
			);
		},
		parent: () => structuredClone(prior?.book ?? null),
	};
}

export function reply({ seq, digest: requestHash }, result, code = null) {
	const body = { seq, requestHash, result, code };
	return { ...body, digest: digest(body) };
}
export function decode(bytes) {
	check(bytes.byteLength <= limit);
	const text = new TextDecoder("utf-8", {
		fatal: true,
		ignoreBOM: true,
	}).decode(bytes);
	const frame = JSON.parse(text);
	check(JSON.stringify(frame) === text);
	return frame;
}
export const economicErrors = new Set([
	"INVALID_STEP",
	"INVALID_SOURCE",
	"INVALID_SETTLEMENT",
	"INVALID_JOURNAL",
	"INVALID_TIME",
	"UNSUPPORTED_BOOK",
	"INSUFFICIENT_DEPTH",
	"CONFLICT",
	"MISMATCH",
	"EXPIRED",
	"STOP",
]);
