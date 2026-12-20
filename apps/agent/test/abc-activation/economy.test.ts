import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	ABC_PILOT,
	ABC_REHEARSAL_ID,
	type ContinuousBatch,
	type ContinuousSnapshot,
	checkActivationProofs,
	continuousBatch,
	continuousStage,
} from "@dodash/models";
import { describe, expect, it, onTestFinished } from "vitest";
import { rehearsalDossier } from "../../../../models/paper-abc-activation.fixture.ts";
import {
	type PaperAbcBook,
	stepPaperAbcBook,
} from "../../../../packages/backtest/scripts/abc-book.js";
import oracle from "../abc-endurance/oracle.json" with { type: "json" };
import { hashCanonical } from "../abc-endurance/proof.js";
import { syntheticReference } from "../abc-lab/indicators.js";
import { fixtureBatch } from "../abc-lab/probe.js";
import { responses as replies } from "../abc-pilot-replies.js";
import {
	activationMetrics,
	createActivationTables,
	readRehearsalControl,
	runActivationTick,
} from "./economy.js";
import { ActivationStorage } from "./storage.js";

const { startAt, firstClose, intervalMs } = ABC_PILOT;
const due = (index: number) => firstClose + index * intervalMs + 60_000;
function setup() {
	const dir = mkdtempSync(join(tmpdir(), "local-economy-"));
	const path = join(dir, "ledger.sqlite");
	let db = new DatabaseSync(path);
	onTestFinished(() => {
		if (db.isOpen) db.close();
		rmSync(dir, { recursive: true, force: true });
	});
	const init = new ActivationStorage(db);
	createActivationTables(db);
	const at = startAt - 3600000;
	const dossier = rehearsalDossier(at);
	const seal = checkActivationProofs(dossier, at);
	if (typeof seal === "string") throw Error(seal);
	expect(
		init.initialize(
			seal,
			() => dossier,
			() => at,
		),
	).toBe("INIT_OK");
	const options = {
		seal,
		reference(batch: ContinuousBatch, previous: ContinuousSnapshot) {
			const index = previous.control.cursor;
			expect(batch).toEqual(fixtureBatch(index));
			return syntheticReference(index).indicators;
		},
	};
	function cold() {
		db.close();
		db = new DatabaseSync(path);
		return db;
	}
	return { db, cold, options };
}

describe("P1.9c V3 — SQLite rehearsal", () => {
	it("restores reservations, passive fills and deferred exits at three cold wakes, including a lost acknowledgment", async () => {
		const { cold, options } = setup();
		for (const index of [0, 1, 2]) {
			const result = await runActivationTick(
				cold(),
				due(index),
				replies(index),
				{ ...options, loseAck: index === 1 },
			);
			expect(result).toEqual({ code: "COMMIT_OK", ended: false });
			const db = cold();
			expect(readRehearsalControl(db, options.seal)).toBe("MATCH");
			const actual = db
				.prepare("SELECT arm,payload FROM activation_books ORDER BY arm")
				.all();
			const books = Object.fromEntries(
				actual.map(({ arm, payload }) => [arm, JSON.parse(String(payload))]),
			);
			expect(hashCanonical(books)).toBe(oracle.proofs[index]!.books);
			const trace = JSON.parse(
				String(
					db
						.prepare("SELECT evidence FROM activation_batches WHERE revision=?")
						.get(index + 1)?.evidence,
				),
			) as { arm: string; decisions: { decision: unknown }[] }[];
			const decisions = Object.fromEntries(
				trace.map(({ arm, decisions }) => [
					arm,
					decisions.map(({ decision }) => decision),
				]),
			);
			expect(hashCanonical(decisions)).toBe(oracle.proofs[index]!.decisions);
			expect(
				db.prepare("SELECT count(*) AS n FROM activation_operations").get()?.n,
			).toBe([5, 10, 20][index]);
			const report = activationMetrics(db);
			expect(report?.cursor).toBe(index + 1);
			for (const arm of ["A", "B", "C"] as const) {
				const p = report!.arms[arm];
				const entries = arm === "A" ? 3 : 1;
				expect(p).toMatchObject({
					capital: 40000,
					limits: { pending: index === 0 ? entries : 0 },
					open: index === 1 ? entries : 0,
					closed: index === 2 ? entries : 0,
					winRate: index === 2 ? 0 : null,
				});
				expect(p.pnl).toBeCloseTo(p.realized + p.unrealized, 8);
				if (index === 0) expect(p.reservation).toBeGreaterThan(0);
				if (index === 1) expect(p.realized).toBe(0);
			}
			const a = report!.arms.A;
			// Exact C2 trace figures (same initial peak and signed mark conventions).
			expect(a.fees).toBe([0, 0.26353084181229935, 1.8562035383569189][index]);
			if (index === 2) {
				expect(a.pnl).toBe(-49.68956507170515);
				expect(a.maxDrawdown).toBe(1 - (40000 + a.pnl) / 40000);
			}
		}
	});
	it("V3: rejects all twelve decisions if the clock reaches the lag limit during calculation", async () => {
		const { db, options } = setup();
		let now = due(0);
		const result = await runActivationTick(db, () => now, replies(0), {
			...options,
			reference(batch, previous) {
				now = firstClose + 900000;
				return options.reference(batch, previous);
			},
		});
		expect(result.code).toBe("LAG_LIMIT");
		expect(
			db.prepare("SELECT cursor,stopped FROM activation_control").get(),
		).toEqual({ cursor: 0, stopped: 1 });
		expect(activationMetrics(db)).toBeNull();
	});
	it("rejects a revised connector without changing the common economic cursor", async () => {
		const { db, options, cold } = setup();
		await runActivationTick(db, due(0), replies(0), options);
		const previous = activationMetrics(db);
		const revised = replies(1);
		revised[3]![0]!.v = "999";
		expect(
			(await runActivationTick(cold(), due(1), revised, options)).code,
		).toBe("INVALID_GRID");
		expect(activationMetrics(cold())).toEqual(previous);
		expect(
			(await runActivationTick(cold(), due(1), replies(1), options)).code,
		).toBe("HALTED");
	});
	it("reports unavailable storage when an invalid grid cannot be durably halted", async () => {
		const { db, options } = setup();
		db.exec(
			`CREATE TRIGGER no_halt BEFORE UPDATE ON activation_control WHEN NEW.stopped=1 BEGIN SELECT RAISE(ABORT,'offline'); END`,
		);
		const invalid = replies(0);
		invalid[0]![0]!.h = "-1";
		expect((await runActivationTick(db, due(0), invalid, options)).code).toBe(
			"STORAGE_UNAVAILABLE",
		);
		expect(
			db.prepare("SELECT cursor,stopped FROM activation_control").get(),
		).toEqual({ cursor: 0, stopped: 0 });
	});
	it("lets a second connection stop a staged tick and preserves open positions without liquidation", async () => {
		const { db, options, cold } = setup();
		for (const i of [0, 1])
			expect(
				(await runActivationTick(db, due(i), replies(i), options)).code,
			).toBe("COMMIT_OK");
		const before = activationMetrics(db);
		const veto = () => {
			const other = new DatabaseSync(db.location()!);
			try {
				new ActivationStorage(other).stop();
			} finally {
				other.close();
			}
		};
		expect(
			(
				await runActivationTick(db, due(2), replies(2), {
					...options,
					beforeCommit: veto,
				})
			).code,
		).toBe("STOPPED");
		const reopened = cold();
		expect(readRehearsalControl(reopened, options.seal)).toBe("STOPPED");
		expect(activationMetrics(reopened)).toEqual(before);
	});
	it("rolls back all arms after interruption and retries only on the next wake", async () => {
		const { db, cold, options } = setup();
		db.exec(
			`CREATE TRIGGER interrupt BEFORE UPDATE ON activation_books WHEN OLD.arm='C' BEGIN SELECT RAISE(ABORT,'interruption'); END`,
		);
		expect(
			(await runActivationTick(db, due(0), replies(0), options)).code,
		).toBe("WAIT");
		for (const table of ["activation_operations", "activation_batches"])
			expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n).toBe(0);
		db.exec("DROP TRIGGER interrupt");
		expect(
			(await runActivationTick(cold(), due(0), replies(0), options)).code,
		).toBe("COMMIT_OK");
	});
	it("refuses an unrelated seal, divergent revisions, and partial statistics", async () => {
		const { db, options } = setup();
		expect(
			(
				await runActivationTick(db, due(0), replies(0), {
					...options,
					seal: { ...options.seal, key: "foreign" },
				})
			).code,
		).toBe("CONFLICT");
		expect(
			(await runActivationTick(db, due(0), replies(0), options)).code,
		).toBe("COMMIT_OK");
		db.exec("UPDATE activation_books SET revision=0 WHERE arm='C'");
		expect(readRehearsalControl(db, options.seal)).toBe("CONFLICT");
		expect(activationMetrics(db)).toBeNull();
		expect(
			(await runActivationTick(db, due(1), replies(1), options)).code,
		).toBe("CONFLICT");
	});
});

// Boundary fixture only: construct the penultimate cold checkpoint from a fresh
// economic step on the final UTC grid. No claim of a complete 8,064-row history.
it("P1.9c V3: final SQLite commit marks all five fills open, then ENDED cannot liquidate them", async () => {
	const { db, options, cold } = setup();
	const revision = ABC_PILOT.count - 1;
	const delta = (revision - 1) * intervalMs;
	const digest = (value: unknown) =>
		createHash("sha256").update(JSON.stringify(value)).digest("hex");
	const observations = (i: number) =>
		Object.fromEntries(
			Object.entries(syntheticReference(i).indicators).map(
				([product, series]) => [
					product,
					series.map(
						(point) =>
							point && {
								...point,
								candleClosedAt: point.candleClosedAt + delta,
							},
					),
				],
			),
		);
	const series = fixtureBatch(0).series.map(({ productId, candles }) => ({
		productId,
		candles: candles.map((c) => ({ ...c, start: c.start + delta })),
	}));
	const batch = continuousBatch(
		series.map((s) => ({ ...s, candles: s.candles.slice(-2) })),
	);
	const closedBatch = Object.fromEntries(
		series.map((s) => [s.productId, s.candles]),
	);
	const trace = [];
	for (const arm of ["A", "B", "C"] as const) {
		const step = await stepPaperAbcBook({
			arm,
			previous: null,
			closedBatch,
			indicators: observations(0),
		});
		if (step === "INVALID") throw Error(step);
		const pockets = Object.fromEntries(
			Object.entries(step.next.pockets).map(([id, pocket]) => [
				id,
				{ ...pocket, revision },
			]),
		);
		const book = { ...step.next, pockets, revision };
		db.prepare(
			"UPDATE activation_books SET payload=?,revision=? WHERE arm=?",
		).run(JSON.stringify(book), revision, arm);
		const { next, ...proof } = continuousStage(arm, revision - 1, batch, {
			next: book,
			decisions: step.decisions.map((decision, i) => ({
				productId: ABC_PILOT.products[i]!,
				decision,
			})),
			operations: step.operations,
		});
		for (const op of proof.operations)
			db.prepare("INSERT INTO activation_operations VALUES(?,?,?,?)").run(
				revision,
				arm,
				op.product,
				op.id,
			);
		trace.push({ ...proof, runId: ABC_REHEARSAL_ID, bookHash: digest(next) });
	}
	const data = JSON.stringify(batch),
		proof = JSON.stringify(trace);
	db.prepare("UPDATE activation_control SET cursor=?").run(revision);
	db.prepare("INSERT INTO activation_batches VALUES(?,?,?,?,?)").run(
		revision,
		batch.close,
		data,
		proof,
		digest([options.seal.key, revision, data, proof]),
	);
	const wire = replies(1).map((raw) =>
		raw.map((bar) => ({ ...bar, t: bar.t + delta, T: bar.T + delta })),
	);
	const final = await runActivationTick(cold(), due(revision), wire, {
		seal: options.seal,
		reference: () => observations(1),
	});
	expect(final).toEqual({ code: "COMMIT_OK", ended: true });
	const after = cold();
	expect(readRehearsalControl(after, options.seal)).toBe("ENDED");
	const books = () =>
		after.prepare("SELECT payload FROM activation_books ORDER BY arm").all();
	const open = books();
	expect(
		open.map(
			({ payload }) =>
				Object.values(
					(JSON.parse(String(payload)) as PaperAbcBook).pockets,
				).filter((p) => p.portfolio.positionQuantity !== 0).length,
		),
	).toEqual([3, 1, 1]);
	expect(
		await runActivationTick(after, due(revision + 1), [], options),
	).toEqual({ code: "ENDED", ended: true });
	expect(books()).toEqual(open);
	expect(activationMetrics(after)).toBeNull(); // The boundary fixture is not a full history.
});
