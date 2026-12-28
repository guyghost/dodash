import {
	planAutonomousEarly,
	autonomousPolicy as policy,
	STOP_DAY,
	validateMarketGrid,
} from "@dodash/models";
import {
	digest,
	emptyBook,
	projectPositions,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { check } from "./wire.mjs";

export const earlyEndpoint = "http://engine/early/v1";
export const earlyLanes = Object.freeze(["producer", "first", "second"]);
const policyHash = digest(policy);
const simulation = "SIM-EARLY-20261230-v1";
const syntheticAt = Date.UTC(2026, 11, 28, 22);
// Exact digest of earlySimulation's fixed, non-promotable allocation + profile.
const syntheticHash =
	"3ed64bd2caf46c09c5f76c3768d7300fe6ca960756bdc908795ac0163454992f";

// Admission and reservation checks stay with the owner. Independently derive
// the ONLY possible grid from its qualification time, never from a close.
export function earlyIdentity({
	run,
	owner,
	manifestHash,
	generation,
	qualifiedAt,
	startAt,
	profile = policy.numericProfile,
}) {
	const synthetic = run === simulation;
	if (synthetic && qualifiedAt === undefined) qualifiedAt = syntheticAt;
	const plan = planAutonomousEarly(qualifiedAt, []);
	check(
		plan !== "BLOCKED" &&
			(synthetic
				? qualifiedAt === syntheticAt &&
					manifestHash === syntheticHash &&
					(generation === 1) === (owner === "sim-owner")
				: run === plan.run && manifestHash !== syntheticHash) &&
			(startAt === undefined || startAt === plan.startAt) &&
			profile === policy.numericProfile &&
			typeof owner === "string" &&
			/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(owner) &&
			typeof manifestHash === "string" &&
			/^[a-f0-9]{64}$/.test(manifestHash) &&
			manifestHash !== emptyBook &&
			Number.isSafeInteger(generation) &&
			generation > 0 &&
			generation < Number.MAX_SAFE_INTEGER - policy.maxL2Reads - STOP_DAY.count,
		"INVALID_CONFIG",
	);
	return Object.freeze({
		protocol: "P2.1z10-v1",
		run,
		owner,
		manifestHash,
		epoch: generation,
		qualifiedAt,
		startAt: plan.startAt,
		profile,
		policyHash,
	});
}

// EARLY does not pass through the historical SIM-* exemption. Both ends check
// every connector against their own last input. A recovery gets a new epoch
// and recomputes from zero; it cannot provide a starting book or sequence.
export function earlyHead(binding, lane) {
	check(earlyLanes.includes(lane), "INVALID_CONFIG");
	const { startAt, epoch } = binding;
	const { intervalMs, products } = policy;
	const grid = {
		products,
		firstClose: startAt + intervalMs,
		endAt: startAt + STOP_DAY.count * intervalMs,
	};
	let seq = 0,
		books = 0,
		previous = null,
		candidate = null,
		observing = false,
		writing = false;
	let current = { generation: epoch, hash: emptyBook, book: null },
		prior = current;
	function reserve(kind, data) {
		check(!writing && !observing, "INVALID_STEP");
		const revision = (prior.book?.revision ?? 0) + Number(kind !== "BOOK");
		check(revision <= STOP_DAY.count, "INVALID_STEP");
		if (kind === "CANDIDATE") {
			const close = startAt + revision * intervalMs;
			check(!candidate, "INVALID_STEP");
			check(data?.close === close, "INVALID_TIME");
			check(
				validateMarketGrid(grid, data, close, previous) === "BATCH_READY",
				"INVALID_SOURCE",
			);
			previous = data;
			candidate = { close };
		} else if (kind === "BOOK") {
			check(
				current.book &&
					++books <= policy.maxL2Reads &&
					products.includes(data?.productId) &&
					Object.keys(data).length === 5,
				"INVALID_SOURCE",
			);
			if (candidate) check(data.receivedAt >= candidate.close, "INVALID_TIME");
			observing = true;
		} else {
			check(
				kind === "PUBLISH" &&
					candidate?.stepHash &&
					data === candidate.stepHash,
			);
			writing = true;
		}
		// Late stops advance the live parent, not the candle's calculation parent.
		const parent = kind === "CANDIDATE" ? prior : current;
		const frame = {
			...binding,
			lane,
			seq: ++seq,
			generation: parent.generation,
			parentHash: parent.hash,
			revision,
			kind,
			data,
		};
		return { ...frame, digest: digest(frame) };
	}
	function accept({ kind, revision, data }, value) {
		const book = kind === "PUBLISH" ? value : value?.book;
		check(book?.revision === revision);
		if (kind === "CANDIDATE") {
			check(
				book.closeAt === candidate.close &&
					value.decisions?.length === products.length &&
					products.every(
						(id, i) =>
							value.decisions[i].productId === id &&
							value.decisions[i].closeAt === candidate.close,
					) &&
					Array.isArray(value.operations) &&
					Array.isArray(value.omissions),
			);
			projectPositions(book);
			candidate.stepHash = digest(value);
			candidate.bookHash = digest(book);
			return;
		}
		const hash = digest(book);
		if (kind === "BOOK") {
			observing = false;
			check(book.closeAt === current.book.closeAt);
			if (value.fill === null) return check(hash === current.hash);
			check(
				value.fill?.productId === data.productId &&
					value.fill.lastTradeAt === data.receivedAt &&
					book.pockets[data.productId].portfolio.positionQuantity === 0,
				"INVALID_SETTLEMENT",
			);
		} else {
			check(
				book.closeAt === candidate.close &&
					(prior !== current || hash === candidate.bookHash),
			);
			candidate = null;
			writing = false;
		}
		projectPositions(book);
		current = {
			book: structuredClone(book),
			hash,
			generation: current.generation + 1,
		};
		if (kind === "PUBLISH" || data.receivedAt < book.closeAt + intervalMs)
			prior = current;
	}
	return {
		reserve,
		accept,
		unchanged(value) {
			check(
				current.book &&
					value.unchanged === current.hash &&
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
				state.generation === current.generation &&
				state.revision === (current.book?.revision ?? 0) &&
				state.bookHash === current.hash
			);
		},
		parent: () => structuredClone(prior.book),
	};
}
