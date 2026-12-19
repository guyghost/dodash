import { afterEach, expect, it, vi } from "vitest";
import {
	type ContinuousEffects,
	type ContinuousSnapshot,
	continuousBatch,
	continuousStage,
	ABC_CONTINUOUS as manifest,
} from "./paper-abc-continuous.js";
import { runPaperAbcContinuousWake as wake } from "./paper-abc-continuous.machine.js";

const { firstClose, products, count, intervalMs } = manifest;
function series(cursor: number) {
	const n = cursor ? 2 : 201;
	return products.map((productId) => ({
		productId,
		candles: Array.from({ length: n }, (_, i) => ({
			start: firstClose + (cursor + i - n) * intervalMs,
			open: 10,
			close: 11,
			high: 11,
			low: 9,
			volume: 1,
		})),
	}));
}
function fixture(cursor = 0) {
	const book = (arm: string) => ({ arm, revision: cursor, open: 1 });
	const snapshot: ContinuousSnapshot = {
		manifest,
		control: { cursor, state: "waiting", stopped: false },
		last: cursor ? continuousBatch(series(cursor - 1)) : null,
		books: { A: book("A"), B: book("B"), C: book("C") },
	};
	let decisions = 0;
	const io = {
		now: vi.fn(() => firstClose + cursor * intervalMs + 60_000),
		read: vi.fn<ContinuousEffects["read"]>(() => structuredClone(snapshot)),
		stop: vi.fn<ContinuousEffects["stop"]>((state) => {
			snapshot.control = { ...snapshot.control, state, stopped: true };
		}),
		fetch: vi.fn<ContinuousEffects["fetch"]>(async (_close, previous) =>
			continuousBatch(series(previous.control.cursor)),
		),
		indicators: vi.fn(async () => ({ value: 1 })),
		stage: vi.fn<ContinuousEffects["stage"]>(
			async (arm, book, batch, indicators, cursor) => {
				const local = book as { revision: number; arm: string; open: number };
				local.revision++;
				const common = indicators as { value: number };
				if (common.value++ !== 1) throw Error("SHARED");
				return continuousStage(arm, cursor, batch, {
					next: local,
					decisions: products.map((productId) => ({
						productId,
						decision: arm === "A" ? "RISK_REFUSED" : "HOLD",
					})),
					operations: [{ product: products[0], id: `op-${cursor}` }],
				});
			},
		),
		commit: vi.fn<ContinuousEffects["commit"]>((previous, batch, staged) => {
			if (snapshot.control.stopped) return "STOPPED";
			if (previous.control.cursor !== snapshot.control.cursor)
				return "CONFLICT";
			snapshot.last = batch;
			for (const arm of ["A", "B", "C"] as const) {
				snapshot.books[arm] = staged[arm].next;
				decisions += staged[arm].decisions.length;
			}
			if (++snapshot.control.cursor === count) snapshot.control.state = "ended";
			return "COMMIT_OK";
		}),
	};
	return { io, snapshot, decisions: () => decisions };
}
afterEach(() => vi.useRealTimers());

it("V1 : aucun chargement marché avant échéance ou hors périmètre", async () => {
	for (const change of [
		{ version: "OTHER" },
		{ runId: "OTHER" },
		{ mode: "REAL" },
		{ transport: "LIVE" },
		{ schema: 2 },
		{ products: [...products].reverse() },
	]) {
		const { io, snapshot } = fixture();
		snapshot.manifest = Object.assign(structuredClone(manifest), change);
		expect((await wake(io)).code).toBe("CONFLICT");
		expect(io.fetch).not.toHaveBeenCalled();
	}
	const { io, snapshot } = fixture();
	io.now.mockReturnValue(firstClose + 59_999);
	expect((await wake(io)).code).toBe("WAIT");
	snapshot.control.state = "idle";
	expect((await wake(io)).code).toBe("DISABLED");
	snapshot.control.state = "waiting";
	snapshot.books.B = snapshot.books.A;
	expect((await wake(io)).code).toBe("CONFLICT");
	expect(io.fetch).not.toHaveBeenCalled();
});

it("V1 : dernier lot unique, fin terminale sans liquidation", async () => {
	const { io, decisions, snapshot } = fixture(count - 1);
	expect(await wake(io)).toMatchObject({
		code: "COMMIT_OK",
		state: "ended",
		nextClose: null,
	});
	expect(snapshot.last?.close).toBe(manifest.endAt);
	expect(snapshot.books.A).toMatchObject({ open: 1 });
	expect((await wake(io)).code).toBe("ENDED");
	expect(io.fetch).toHaveBeenCalledTimes(1);
	expect(decisions()).toBe(12);
});

it("V3 : réveils concurrents BUSY, trois calculs isolés, douze décisions une seule fois", async () => {
	const { io, decisions } = fixture();
	const first = wake(io);
	expect((await wake(io)).code).toBe("BUSY");
	expect((await first).code).toBe("COMMIT_OK");
	expect((await wake({ ...io })).code).toBe("WAIT");
	expect(io.indicators).toHaveBeenCalledTimes(1);
	expect(io.stage).toHaveBeenCalledTimes(3);
	expect(io.commit).toHaveBeenCalledTimes(1);
	expect(decisions()).toBe(12);
});

it("V3 : même lot ignoré, même clé révisée bloquée sans autre calcul", async () => {
	const { io, snapshot, decisions } = fixture(2);
	io.fetch.mockResolvedValueOnce(snapshot.last!);
	expect((await wake(io)).code).toBe("DUPLICATE");
	const changed = series(1);
	changed[0]!.candles[1]!.volume++;
	io.fetch.mockResolvedValueOnce(continuousBatch(changed));
	expect((await wake(io)).code).toBe("CONFLICT");
	expect(snapshot.control.state).toBe("halted");
	expect(io.stage).not.toHaveBeenCalled();
	expect(decisions()).toBe(0);
});

it("V3 : trou intérieur et bougie ultérieure échouent avant tout calcul", async () => {
	for (const offset of [10, 201]) {
		const { io } = fixture();
		const s = series(0);
		if (offset === 201)
			s[1]!.candles.push({ ...s[1]!.candles[0]!, start: firstClose });
		else s[1]!.candles.splice(offset, 1);
		io.fetch.mockResolvedValue(continuousBatch(s));
		expect((await wake(io)).code).toBe("INVALID_GRID");
		expect(io.indicators).not.toHaveBeenCalled();
	}
});

it("V3 : publication tardive puis 14:59 autorisé, 15:00 interdit même avant commit", async () => {
	const { io, decisions } = fixture();
	const late = series(0);
	late[2]!.candles.pop();
	io.fetch.mockResolvedValueOnce(continuousBatch(late));
	expect((await wake(io)).code).toBe("SOURCE_UNAVAILABLE");
	io.now.mockReturnValue(firstClose + 899_999);
	expect((await wake(io)).code).toBe("COMMIT_OK");
	expect(decisions()).toBe(12);
	const other = fixture();
	other.io.now.mockReturnValue(firstClose + 900_000);
	expect((await wake(other.io)).code).toBe("LAG_LIMIT");
	expect(other.io.fetch).not.toHaveBeenCalled();
	const before = fixture();
	before.io.indicators.mockImplementationOnce(async () => {
		before.io.now.mockReturnValue(firstClose + 900_000);
		return { value: 1 };
	});
	expect((await wake(before.io)).code).toBe("LAG_LIMIT");
	expect(before.io.commit).not.toHaveBeenCalled();
});

it("V3 : garde à la dernière milliseconde avant le départ de la source", async () => {
	const { io } = fixture();
	io.now
		.mockReturnValueOnce(firstClose + 899_999)
		.mockReturnValue(firstClose + 900_000);
	expect((await wake(io)).code).toBe("LAG_LIMIT");
	expect(io.fetch).not.toHaveBeenCalled();
});

it("V3 : identité, empreinte, révision ou décisions incohérentes : aucun commit", async () => {
	for (const change of [
		{ configHash: "OTHER" },
		{ fingerprint: "OTHER" },
		{ previousRevision: 1 },
		{ close: firstClose + intervalMs },
		{ next: { arm: "C", revision: 1 } },
		{ decisions: [] },
	]) {
		const { io, decisions } = fixture();
		const stage = io.stage.getMockImplementation()!;
		io.stage.mockImplementationOnce(async (...args) => ({
			...(await stage(...args)),
			...change,
		}));
		expect((await wake(io)).code).toBe(
			"decisions" in change ? "ARM_FAILED" : "CONFLICT",
		);
		expect(io.commit).not.toHaveBeenCalled();
		expect(decisions()).toBe(0);
	}
});

it("V3 : limite source totale de 30 s avec abandon et sans avance", async () => {
	vi.useFakeTimers();
	const { io } = fixture();
	io.fetch.mockImplementationOnce(() => new Promise(() => {}));
	const pending = wake(io);
	await vi.advanceTimersByTimeAsync(30_000);
	expect((await pending).code).toBe("SOURCE_UNAVAILABLE");
	expect(io.fetch.mock.calls[0]?.[2].aborted).toBe(true);
	expect(io.commit).not.toHaveBeenCalled();
});

it("V3 : panne d'un bras durable et zéro publication partielle", async () => {
	const { io, snapshot, decisions } = fixture();
	io.stage.mockRejectedValueOnce(Error("COMMIT_OK"));
	expect((await wake(io)).code).toBe("ARM_FAILED");
	expect(snapshot.books.C).toMatchObject({ revision: 0 });
	expect((await wake(io)).code).toBe("FAILED");
	expect(decisions()).toBe(0);
	expect(io.fetch).toHaveBeenCalledTimes(1);
});

it("V3 : STOP pendant l'application invalide les préparations", async () => {
	const { io, snapshot, decisions } = fixture();
	io.indicators.mockImplementationOnce(async () => {
		await wake(io, "STOP");
		return { value: 1 };
	});
	expect((await wake(io)).state).toBe("halted");
	expect(snapshot.control.stopped).toBe(true);
	expect(decisions()).toBe(0);
});

it.each([false, true])(
	"V3 : crash, transaction présente=%s, réconciliation et reprise à froid",
	async (present) => {
		const { io, snapshot, decisions } = fixture();
		const commit = io.commit.getMockImplementation()!;
		io.commit.mockImplementationOnce((...args) => {
			if (present) commit(...args);
			throw Error("UNKNOWN");
		});
		expect((await wake(io)).code).toBe(present ? "COMMIT_OK" : "WAIT");
		expect(io.read.mock.calls.at(-1)?.[0]?.C.revision).toBe(1);
		expect(io.commit).toHaveBeenCalledTimes(1);
		expect(decisions()).toBe(present ? 12 : 0);
		expect((await wake({ ...io })).code).toBe(present ? "WAIT" : "COMMIT_OK");
		expect(snapshot.control.cursor).toBe(1);
		expect(decisions()).toBe(12);
	},
);

it("V3 : preuve partielle ou stockage indisponible après commit incertain, aucune réécriture", async () => {
	for (const partial of [true, false]) {
		const { io, decisions } = fixture();
		io.commit.mockImplementationOnce(() => {
			io.read.mockImplementationOnce(() => {
				if (partial) return "CONFLICT";
				throw Error("UNKNOWN");
			});
			return "COMMIT_UNKNOWN";
		});
		expect((await wake(io)).code).toBe(
			partial ? "CONFLICT" : "STORAGE_UNAVAILABLE",
		);
		expect(io.stop).toHaveBeenCalledTimes(partial ? 1 : 0);
		expect(io.commit).toHaveBeenCalledTimes(1);
		expect(decisions()).toBe(0);
	}
});
