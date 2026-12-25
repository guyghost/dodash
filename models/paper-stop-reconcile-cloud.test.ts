import { describe, expect, it } from "vitest";
import { resolveContainerTick } from "./paper-stop-container.js";
import { resolveInterlockTick } from "./paper-stop-interlock-cloud.js";
import { trialEvents as e } from "./paper-stop-reconcile-cloud.fixture.js";
import {
	initialReconciliationTrial as init,
	resolveReconciliationTrial as step,
	resolveReconciliationTick as tick,
	resolveReconciliationWake as wake,
} from "./paper-stop-reconcile-cloud.js";
import { resolveRestoreTick } from "./paper-stop-restore-wake.js";

const { at } = e[0],
	config = String(at);
const prefix = (n: number) => e.slice(0, n).reduce(step, init());
describe("P2.1o V1 — admission et orchestrateur", () => {
	it("isole la minute du 25 ou 26 décembre sans élargir les anciens modes", () => {
		for (const day of [25, 26]) {
			const t = Date.UTC(2026, 11, day, 23, 59),
				c = String(t);
			expect(tick(c, t, t)).toBe("ADMIT");
			expect(tick(c, t + 59_999, t + 59_999)).toBe("ADMIT");
			expect(tick(c, t + 60_000, t + 60_000)).toBe("WRONG_TICK");
			expect(tick(c, t, t + 60_000)).toBe("OUTSIDE_WINDOW");
			expect(tick(c, t + 1, t)).toBe("OUTSIDE_WINDOW");
		}
		for (const t of [Date.UTC(2026, 11, 24), Date.UTC(2026, 11, 27), at + 1])
			expect(tick(String(t), t, t)).toBe("INVALID_CONFIG");
		for (const old of [
			resolveContainerTick,
			resolveRestoreTick,
			resolveInterlockTick,
		])
			expect(old(config, at, at)).toBe("INVALID_CONFIG");
		expect(tick(undefined, at, at)).toBe("DISARMED");
		expect(tick(at, at, at)).toBe("INVALID_CONFIG");
		const idle = init();
		expect(step(idle, { ...e[0], now: at + 60_000 })).toBe(idle);
	});
	for (const i of [2, 6] as const)
		it(`borne ${e[i].type} au premier réveil exact du bon objet`, () => {
			const waiting = prefix(i),
				event = e[i],
				{ now, alarmInfo } = event;
			for (const offset of [-1, 0, 59_999, 60_000]) {
				const admit = offset >= 0 && offset < 60_000;
				expect(wake(config, waiting, alarmInfo, now + offset)).toBe(
					admit ? "ADMIT" : "OUTSIDE_WINDOW",
				);
				expect(step(waiting, { ...event, now: now + offset }) === waiting).toBe(
					!admit,
				);
			}
			for (const bad of [
				{ ...alarmInfo, isRetry: true },
				{ ...alarmInfo, retryCount: 1 },
			]) {
				expect(wake(config, waiting, bad, now)).toBe("RETRY");
				expect(step(waiting, { ...event, alarmInfo: bad })).toBe(waiting);
			}
			for (const bad of [
				null,
				{},
				e[i === 2 ? 6 : 2].alarmInfo,
				{ ...alarmInfo, retryCount: -1 },
			])
				expect(wake(config, waiting, bad, now)).toBe("WRONG_ALARM");
			expect(wake(undefined, waiting, alarmInfo, now)).toBe("DISARMED");
			for (const bad of [
				prefix(i + 1),
				{ ...waiting, at: at + 60_000 },
				{ ...waiting, startedAt: at },
				{ ...waiting, boot12: null },
				{ ...waiting, code: "MATCH" as const },
			])
				expect(wake(config, bad, alarmInfo, now)).toBe("INVALID_STATE");
			expect(wake(config, waiting, alarmInfo, at + 1_500_000)).toBe(
				"OUTSIDE_WINDOW",
			);
		});
	it("ignore les réservations parasites et les doublons sans décaler la fenêtre", () => {
		for (let i = 0; i <= e.length; i++) {
			const s = prefix(i);
			for (const old of e.slice(0, i)) expect(step(s, old)).toBe(s);
			for (const j of [0, 2, 6] as const)
				if (i !== j) expect(step(s, e[j])).toBe(s);
		}
	});
	it("refuse la vente sans chevauchement ni preuve conforme", () => {
		for (const verdict of ["NO_OVERLAP", "INVALID_TRACE"] as const) {
			const failed = step(prefix(3), { ...e[3], verdict });
			expect(failed).toMatchObject({
				status: "failed",
				code: verdict,
				boot13: null,
			});
			expect(e.reduce(step, failed)).toBe(failed);
		}
	});
	it("lie la vente au processus 13 et exige trois UUID v4 distincts", () => {
		for (const i of [1, 3, 4, 7] as const)
			expect(step(prefix(i), { ...e[i], bootId: "invalid" }).code).toBe(
				"INVALID_BOOT",
			);
		expect(step(prefix(3), { ...e[3], bootId: e[1].bootId }).code).toBe(
			"INVALID_BOOT",
		);
		expect(step(prefix(4), { ...e[4], bootId: e[7].bootId }).code).toBe(
			"INVALID_BOOT",
		);
		for (const bootId of [e[1].bootId, e[3].bootId])
			expect(step(prefix(7), { ...e[7], bootId }).code).toBe("INVALID_BOOT");
	});
	it("ne saute ni autorisation ni sauvegarde et ne rouvre aucun terminal", () => {
		for (const [i, j] of [
			[3, 4],
			[4, 5],
			[7, 8],
		] as const)
			expect(step(prefix(i), e[j]).code).toBe("INVALID_SEQUENCE");
		for (let i = 0; i < e.length; i++)
			for (const type of ["FAIL", "HALT"] as const) {
				const s = step(prefix(i), { type, now: e[8].now });
				expect(s.status).toBe(type === "FAIL" ? "failed" : "halted");
				expect(e.reduce(step, s)).toBe(s);
			}
		expect(step(prefix(9), { type: "FAIL", now: e[8].now }).code).toBe("MATCH");
	});
	it("ne renouvelle jamais les cinq minutes après une autorisation ou sauvegarde", () => {
		for (const i of [1, 3, 4, 5, 7, 8] as const) {
			const s = prefix(i);
			const deadline = s.startedAt! + 300_000;
			expect(step(s, { ...e[i], now: deadline - 1 }).status).not.toBe("failed");
			expect(step(s, { ...e[i], now: deadline }).code).toBe("EXPIRED");
			for (const now of [NaN, s.lastAt! - 1])
				expect(step(s, { ...e[i], now }).code).toBe("INVALID_TIME");
		}
	});
});
