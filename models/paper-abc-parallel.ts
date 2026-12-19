import { ABC_PROTOCOL as protocol } from "./paper-abc-holdout.js";
import type {
	PaperAbcBatch,
	PaperAbcCursor,
	PaperAbcPreflight,
	PaperAbcReceipt,
	PaperAbcSnapshot,
	PaperAbcState,
} from "./paper-abc-parallel.types.js";

const arms = ["A", "B", "C"] as const;
const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"] as const;
const interval = protocol.intervalMs;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const aligned = (n: number) => count(n) && n % interval === 0;
const localId = (id: string) =>
	typeof id === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(id);

// Journal rows cross a JSON boundary. Reject unmodeled settings and payloads.
function exact(value: object, keys: readonly string[]) {
	return (
		!!value &&
		Object.keys(value).length === keys.length &&
		keys.every((key) => Object.hasOwn(value, key))
	);
}
function dense<T>(values: readonly T[]) {
	return Array.isArray(values) && Object.keys(values).length === values.length;
}

// Synthetic controls only: never accept a trade or an altered book as a probe.
function flat(state: PaperAbcState) {
	return (
		exact(state, ["limit", "balances"]) &&
		state.limit === protocol.portfolioRisk.maxGrossExposure &&
		exact(state.balances, products) &&
		products.every((p) => state.balances[p] === protocol.initialUsdPerProduct)
	);
}
function validCursor(cursor: PaperAbcCursor, runId: string) {
	return (
		exact(cursor, ["runId", "close", "fingerprint", "revisions"]) &&
		cursor.runId === runId &&
		aligned(cursor.close) &&
		typeof cursor.fingerprint === "string" &&
		cursor.fingerprint.length > 0 &&
		exact(cursor.revisions, arms) &&
		arms.every(
			(a) =>
				count(cursor.revisions[a]) &&
				cursor.revisions[a] === cursor.revisions.A,
		) &&
		(cursor.revisions.A === 0) === (cursor.fingerprint === "GENESIS")
	);
}

/** A supplied cursor must come from the journal after checking all durable rows. */
export function paperAbcStart(
	p: PaperAbcPreflight,
	durable?: PaperAbcCursor,
): PaperAbcCursor | null {
	if (
		!exact(p, [
			"runId",
			"mode",
			"transport",
			"broker",
			"version",
			"firstClose",
			"warmup",
			"arms",
		]) ||
		p.mode !== "SYNTHETIC_LOCAL" ||
		!localId(p.runId) ||
		p.version !== "P1.7a-v1" ||
		p.transport !== "SIMULATED" ||
		p.broker !== "SIMULATED" ||
		!aligned(p.firstClose) ||
		p.firstClose < interval ||
		!exact(p.warmup, products) ||
		!products.every((id) => p.warmup[id] === protocol.warmup) ||
		!dense(p.arms) ||
		p.arms.length !== arms.length ||
		!arms.every((arm) => {
			const actor = p.arms.find((a) => a?.arm === arm);
			return (
				!!actor &&
				exact(actor, ["arm", "identity", "config", "flat", "state"]) &&
				actor.identity === `${p.runId}:${arm}` &&
				actor.config === protocol.arms[arm].configHash &&
				actor.flat === true &&
				flat(actor.state)
			);
		}) ||
		new Set(p.arms.map((a) => a.state.balances)).size !== arms.length
	)
		return null;
	const close = p.firstClose - interval;
	if (durable !== undefined)
		return validCursor(durable, p.runId) &&
			durable.close === close + durable.revisions.A * interval
			? durable
			: null;
	return {
		runId: p.runId,
		close,
		fingerprint: "GENESIS",
		revisions: { A: 0, B: 0, C: 0 },
	};
}

/** Canonical, lossless content key for four synthetic candles (no wall clock). */
export function paperAbcFingerprint(candles: PaperAbcSnapshot["candles"]) {
	return JSON.stringify(
		candles.map(({ productId, close, price }) => [productId, close, price]),
	);
}
function validSnapshot(s: PaperAbcSnapshot) {
	return (
		exact(s, ["close", "asOf", "fingerprint", "candles"]) &&
		aligned(s.close) &&
		count(s.asOf) &&
		dense(s.candles) &&
		s.candles.length === products.length &&
		products.every((p, i) => {
			const c = s.candles[i];
			return (
				c?.productId === p &&
				exact(c, ["productId", "close", "price"]) &&
				c.close === s.close &&
				Number.isFinite(c.price) &&
				c.price > 0
			);
		}) &&
		s.fingerprint === paperAbcFingerprint(s.candles)
	);
}
function validReceipt(
	r: PaperAbcReceipt,
	{ runId, previous, snapshot }: PaperAbcBatch,
) {
	return (
		exact(r, [
			"runId",
			"arm",
			"identity",
			"config",
			"close",
			"fingerprint",
			"previousRevision",
			"revision",
			"decisions",
			"operations",
			"state",
		]) &&
		arms.includes(r.arm) &&
		r.runId === runId &&
		r.identity === `${runId}:${r.arm}` &&
		r.config === protocol.arms[r.arm].configHash &&
		r.close === snapshot.close &&
		r.fingerprint === snapshot.fingerprint &&
		r.previousRevision === previous.revisions[r.arm] &&
		count(r.revision) &&
		r.revision === r.previousRevision + 1 &&
		flat(r.state) &&
		dense(r.decisions) &&
		r.decisions.length === products.length &&
		products.every((p, i) => {
			const d = r.decisions[i];
			return (
				d?.productId === p &&
				exact(d, ["productId", "decision"]) &&
				(d.decision === "HOLD" || d.decision === "RISK_REFUSED")
			);
		}) &&
		dense(r.operations) &&
		r.operations.every(
			(op) =>
				exact(op, ["productId", "operationId"]) &&
				products.includes(op.productId) &&
				localId(op.operationId),
		) &&
		new Set(r.operations.map((op) => `${op.productId}:${op.operationId}`))
			.size === r.operations.length
	);
}

export function resolvePaperAbcBatch(batch: PaperAbcBatch) {
	const { runId, mode, expectedClose, snapshot, previous, receipts } = batch;
	if (
		!exact(batch, [
			"runId",
			"mode",
			"expectedClose",
			"snapshot",
			"previous",
			"receipts",
		]) ||
		mode !== "SYNTHETIC_LOCAL" ||
		!localId(runId)
	)
		return { type: "FAIL", reason: "INVALID_SCOPE" } as const;
	if (
		!validCursor(previous, runId) ||
		expectedClose !== previous.close + interval
	)
		return { type: "HALT", reason: "INVALID_CURSOR" } as const;
	if (!validSnapshot(snapshot))
		return { type: "HALT", reason: "INVALID_SNAPSHOT" } as const;
	if (
		snapshot.close === previous.close &&
		snapshot.fingerprint === previous.fingerprint
	)
		return { type: "DUPLICATE" } as const;
	if (snapshot.close !== expectedClose)
		return { type: "HALT", reason: "OUT_OF_SEQUENCE" } as const;
	if (snapshot.asOf < snapshot.close) return { type: "WAIT" } as const;
	if (
		!dense(receipts) ||
		receipts.length > arms.length ||
		!receipts.every((r) => validReceipt(r, batch)) ||
		new Set(receipts.map((r) => r.arm)).size !== receipts.length ||
		new Set(receipts.map((r) => r.state.balances)).size !== receipts.length
	)
		return { type: "HALT", reason: "INVALID_RECEIPT" } as const;
	if (receipts.length === 0) return { type: "APPLY" } as const;
	if (receipts.length < arms.length) return { type: "WAIT" } as const;
	const revisions = { ...previous.revisions };
	for (const r of receipts) revisions[r.arm] = r.revision;
	const cursor: PaperAbcCursor = {
		runId,
		close: snapshot.close,
		fingerprint: snapshot.fingerprint,
		revisions,
	};
	return { type: "COMMIT", cursor } as const;
}

export function paperAbcOpen(
	previous: PaperAbcCursor,
	snapshot: PaperAbcSnapshot,
): PaperAbcBatch {
	return {
		runId: previous.runId,
		mode: "SYNTHETIC_LOCAL",
		expectedClose: previous.close + interval,
		previous,
		snapshot,
		receipts: [],
	};
}
export function paperAbcReconciled(
	batch: PaperAbcBatch,
	proof: "PRESENT" | "ABSENT" | "CONFLICT",
	cursor: PaperAbcCursor,
) {
	const result = resolvePaperAbcBatch(batch);
	if (result.type !== "COMMIT" || !validCursor(cursor, batch.runId))
		return false;
	const expected =
		proof === "PRESENT"
			? result.cursor
			: proof === "ABSENT"
				? batch.previous
				: null;
	return (
		expected?.close === cursor.close &&
		expected.fingerprint === cursor.fingerprint &&
		arms.every((a) => expected.revisions[a] === cursor.revisions[a])
	);
}
