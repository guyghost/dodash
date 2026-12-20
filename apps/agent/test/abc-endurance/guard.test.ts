import {
	ABC_CONTINUOUS,
	continuousBatch,
	continuousStage,
	ABC_ENDURANCE as limits,
	type PaperAbcArm,
} from "@dodash/models";
import { describe, expect, it } from "vitest";
import { EnduranceGuard } from "./guard.js";
import { createEnduranceStorage } from "./guard-fixture.js";

function scenario() {
	const fixture = createEnduranceStorage();
	const clock = { now: Date.UTC(2026, 11, 20) };
	const expiresAt = clock.now + limits.maxDurationMs;
	const cold = (version = "test-v1", expires = expiresAt) =>
		new EnduranceGuard(fixture.storage, version, expires, () => clock.now);
	return { ...fixture, clock, expiresAt, cold };
}

// Lots réduits aux seules données requises par le modèle économique, vrai journal SQLite.
function commit(guard: EnduranceGuard) {
	const previous = guard.journal.read();
	if (previous === "CONFLICT") throw Error("CONFLICT");
	const { cursor } = previous.control;
	const { firstClose, intervalMs, warmup, products } = ABC_CONTINUOUS;
	const length = cursor ? 2 : warmup + 1;
	const batch = continuousBatch(
		products.map((productId) => ({
			productId,
			candles: Array.from({ length }, (_, n) => ({
				start: firstClose + (cursor - length + n) * intervalMs,
				open: 10,
				high: 11,
				low: 9,
				close: 10,
				volume: 2,
			})),
		})),
	);
	const stage = (arm: PaperAbcArm) =>
		continuousStage(arm, cursor, batch, {
			next: { arm, revision: cursor + 1, label: "é" },
			decisions: products.map((productId) => ({ productId, decision: "HOLD" })),
			operations: [],
		});
	guard.beforeCommit();
	expect(
		guard.journal.commit(previous, batch, {
			A: stage("A"),
			B: stage("B"),
			C: stage("C"),
		}),
	).toBe("COMMIT_OK");
	expect(guard.journal.read()).toMatchObject({
		control: { cursor: cursor + 1 },
	});
}

describe("P1.7f / V2 — budget distinct des preuves SQLite", () => {
	it("144 lots à froid : coupure unique 48, pause durable 72 et STOP vérifié", () => {
		const { cold, clock, telemetry } = scenario();
		let pausedAt = 0;
		for (let cursor = 0; cursor < 144; cursor++) {
			let guard = cold();
			if (cursor === 72) {
				clock.now += 89_999;
				expect(cold().reserve()).toEqual({ code: "PAUSE" });
				clock.now++;
				guard = cold();
			}
			const admission = guard.reserve();
			expect(admission).toMatchObject({
				code: "DUE",
				cursor,
				attempt: cursor + 1 + Number(cursor > 47),
				previousState: "waiting",
			});
			if (cursor === 47) {
				expect(guard.interrupt48()).toBe(true);
				expect(guard.interrupt48()).toBe(false);
				guard.finish("waiting");
				guard = cold();
				expect(guard.reserve()).toMatchObject({
					code: "DUE",
					cursor: 47,
					attempt: 49,
					retry48: true,
				});
				expect(guard.interrupt48()).toBe(false);
			}
			if (cursor === 72) expect(admission).toMatchObject({ pausedAt });
			commit(guard);
			if (cursor === 71) pausedAt = clock.now;
			const metrics = guard.finish(cursor === 143 ? "draining" : "waiting");
			expect(metrics.totalRowsWritten).toBe(telemetry.rowsWritten);
			expect(metrics.maxRowBytes).toBeGreaterThan(0);
			expect(metrics.stateBytes).toBe(
				["A", "B", "C"].reduce(
					(sum, arm) =>
						sum +
						Buffer.byteLength(
							JSON.stringify({ arm, revision: cursor + 1, label: "é" }),
						),
					0,
				),
			);
		}
		const stop = cold();
		expect(stop.reserve()).toMatchObject({
			code: "DUE",
			cursor: 144,
			attempt: 146,
			previousState: "draining",
		});
		stop.journal.stop("halted", "STOPPED");
		stop.finish("stopped");
		const verify = cold();
		expect(verify.reserve()).toMatchObject({
			code: "DUE",
			cursor: 144,
			attempt: 147,
			previousState: "stopped",
		});
		expect(verify.check()).toBe("HALTED");
		expect(verify.journal.counts()).toEqual({
			batches: 144,
			decisions: 1728,
			operations: 0,
		});
		verify.finish("completed");
		expect(cold().reserve()).toEqual({ code: "COMPLETED" });
	});
	it("débite toute tentative même interrompue, sans créer de décision, jusqu’à la 152e incluse", () => {
		const { cold } = scenario();
		for (let attempt = 1; attempt <= 152; attempt++) {
			const guard = cold();
			expect(guard.reserve()).toMatchObject({
				code: "DUE",
				cursor: 0,
				attempt,
			});
			expect(guard.metrics().totalRowsWritten).toBeGreaterThanOrEqual(
				(attempt - 1) * 128,
			);
		}
		expect(cold().reserve()).toEqual({ code: "BUDGET_LIMIT" });
	});
	it("borne l’accès avant la réservation et vérifie le temps avant commit", () => {
		const { cold, clock, expiresAt, telemetry } = scenario();
		const guard = cold();
		expect(guard.reserve().code).toBe("DUE");
		clock.now += 29_999;
		expect(guard.check()).toBe("DUE");
		clock.now++;
		expect(guard.check()).toBe("BUDGET_LIMIT");
		clock.now = expiresAt;
		expect(() => guard.beforeCommit()).toThrow("EXPIRED");
		const before = { ...telemetry };
		expect(cold().reserve()).toEqual({ code: "EXPIRED" });
		expect(telemetry).toEqual(before);
	});
	it("refuse toute nouvelle provision sans marge ou à 16 Mio et ne remplace pas une métrique absente par 0", () => {
		const { cold, db, telemetry } = scenario();
		const guard = cold();
		guard.reserve();
		telemetry.databaseSize = 16 * 1024 * 1024;
		expect(guard.check()).toBe("BUDGET_LIMIT");
		expect(cold().reserve().code).toBe("BUDGET_LIMIT");
		telemetry.databaseSize = Number.NaN;
		expect(() => cold().reserve()).toThrow("INVALID_TELEMETRY");
		telemetry.databaseSize = 4096;
		db.exec("UPDATE endurance_guard SET written=25000-128");
		expect(cold().reserve().code).toBe("BUDGET_LIMIT");
	});
	it("préserve l’identité et refuse tout redémarrage en cas de preuve ou budget fragmentaire", () => {
		const { cold, db, expiresAt } = scenario();
		const guard = cold();
		expect(guard.reserve().code).toBe("DUE");
		expect(cold("other").reserve().code).toBe("CONFLICT");
		expect(cold("test-v1", expiresAt - 1).reserve().code).toBe("CONFLICT");
		db.exec("DELETE FROM abc_books WHERE arm='C'");
		expect(cold().reserve().code).toBe("CONFLICT");
		db.exec("DELETE FROM endurance_guard");
		expect(cold().reserve().code).toBe("CONFLICT");
	});
	it("invalide une préparation périmée ou arrêtée sans restituer le budget", () => {
		const { cold } = scenario();
		const first = cold(),
			second = cold();
		first.reserve();
		second.reserve();
		expect(first.check()).toBe("CONFLICT");
		expect(() => first.finish("waiting")).toThrow("CONFLICT");
		second.journal.stop("halted", "STOPPED");
		expect(second.check()).toBe("HALTED");
		second.finish("halted");
		expect(cold().reserve().code).toBe("HALTED");
	});
	it("compte la transaction finale ; perte de stockage et échec terminal restent bloquants", () => {
		const { cold, db, telemetry } = scenario();
		const guard = cold();
		guard.reserve();
		const metrics = guard.finish("failed");
		expect(metrics).toMatchObject({
			rowsRead: telemetry.rowsRead,
			rowsWritten: telemetry.rowsWritten,
			totalRowsWritten: telemetry.rowsWritten,
		});
		expect(cold().reserve().code).toBe("FAILED");
		db.exec("ALTER TABLE endurance_guard RENAME COLUMN attempt TO broken");
		expect(() => cold().reserve()).toThrow();
	});
});
