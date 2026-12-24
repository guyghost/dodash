import { describe, expect, it } from "vitest";
import { resolveContainerTick } from "./paper-stop-container.js";
import { first, second } from "./paper-stop-restore.fixture.js";
import {
	initialPaperStopRestore,
	resolvePaperStopRestore as step,
} from "./paper-stop-restore.js";
import {
	RESTORE_DELAY_MS,
	resolveRestoreTick as tick,
	resolveRestoreWake as wake,
} from "./paper-stop-restore-wake.js";

const t = Date.UTC(2026, 11, 24),
	config = String(t),
	stop = t + 80_013,
	due = stop + 120_000;
const alarm = { scheduledTime: due, isRetry: false, retryCount: 0 };
const running = step(initialPaperStopRestore(), { type: "RESERVE_12", now: t });
const saved = step(running, { type: "SAVE_12", now: stop - 10, proof: first });
const offline = step(saved, { type: "STOPPED_12", now: stop });

describe("P2.1k3 V8 — admission Cron et alarme durable", () => {
	it("isole toutes les minutes du 24 décembre UTC du contrôle historique du 23", () => {
		for (const at of [t, t + 86_400_000 - 60_000]) {
			const old = at - 86_400_000;
			expect(tick(String(at), at, at)).toBe("ADMIT");
			expect(resolveContainerTick(String(at), at, at)).toBe("INVALID_CONFIG");
			expect(tick(String(old), old, old)).toBe("INVALID_CONFIG");
			expect(resolveContainerTick(String(old), old, old)).toBe("ADMIT");
		}
	});
	it("refuse la configuration absente, mal formée ou hors date avant toute reprise", () => {
		expect(tick(undefined, t, t)).toBe("DISARMED");
		expect(wake(undefined, offline, alarm, due)).toBe("DISARMED");
		for (const bad of [
			null,
			false,
			t,
			{},
			"",
			`0${t}`,
			`${t} `,
			String(t + 1),
			String(t - 60000),
			String(t + 86400000),
		]) {
			expect(tick(bad, t, t)).toBe("INVALID_CONFIG");
			expect(wake(bad, offline, alarm, due)).toBe("DISARMED");
		}
	});
	it("exige T ≤ tick ≤ réception < T+60 s sans arrondir", () => {
		for (const time of [t, t + 1, t + 59_999])
			expect(tick(config, time, time)).toBe("ADMIT");
		for (const time of [t - 1, t + 60_000, t + 0.5, NaN])
			expect(tick(config, time, t)).toBe("WRONG_TICK");
		for (const now of [t, t + 60_000, t + 1.5, Infinity])
			expect(tick(config, t + 1, now)).toBe("OUTSIDE_WINDOW");
	});
	it("calcule l’échéance depuis STOPPED_12 et admet la seule minute de livraison", () => {
		expect(RESTORE_DELAY_MS).toBe(120_000);
		for (const now of [due, due + 59_999])
			expect(wake(config, offline, alarm, now)).toBe("ADMIT");
		for (const now of [
			due - 1,
			due + 60_000,
			due + 0.5,
			NaN,
			Number.MAX_SAFE_INTEGER + 1,
		])
			expect(wake(config, offline, alarm, now)).toBe("OUTSIDE_WINDOW");
		expect(offline.lastAt).toBe(stop);
	});
	it("borne l’arrêt à [T,T+360 s[ et exige un entier sûr", () => {
		for (const lastAt of [
			t,
			t + 359_999,
			t - 1,
			t + 360_000,
			t + 0.5,
			NaN,
			Infinity,
		]) {
			const scheduledTime = lastAt + 120_000;
			expect(
				wake(
					config,
					{ ...offline, lastAt },
					{ ...alarm, scheduledTime },
					scheduledTime,
				),
			).toBe(
				lastAt === t || lastAt === t + 359_999 ? "ADMIT" : "INVALID_STATE",
			);
		}
	});
	it("refuse une autre alarme ou des métadonnées incomplètes ou ambiguës", () => {
		for (const bad of [
			undefined,
			null,
			[],
			{},
			{ scheduledTime: due },
			{ ...alarm, scheduledTime: due - 1 },
			{ ...alarm, scheduledTime: due + 1 },
			{ ...alarm, scheduledTime: String(due) },
			{ ...alarm, isRetry: 0 },
			{ ...alarm, retryCount: "0" },
			{ ...alarm, retryCount: -1 },
			{ ...alarm, retryCount: 0.1 },
		])
			expect(wake(config, offline, bad, due)).toBe("WRONG_ALARM");
	});
	it("refuse chaque indicateur de répétition indépendant et le doublon après réservation", () => {
		for (const info of [
			{ ...alarm, isRetry: true },
			{ ...alarm, retryCount: 1 },
			{ ...alarm, isRetry: true, retryCount: 2 },
		])
			expect(wake(config, offline, info, due)).toBe("RETRY");
		const reserved = step(offline, { type: "RESERVE_13", now: due });
		const restored = step(reserved, {
			type: "SAVE_13",
			now: due + 50,
			proof: second,
		});
		for (const state of [
			initialPaperStopRestore(),
			running,
			saved,
			reserved,
			restored,
			step(restored, { type: "STOPPED_13", now: due + 51 }),
			step(offline, { type: "STOP", now: due }),
			step(offline, { type: "FAIL", now: due }),
		])
			expect(wake(config, state, alarm, due + 100)).toBe("INVALID_STATE");
	});
	it("revalide la publication 12 et la sauvegarde avant réservation sans modifier le journal", () => {
		for (const state of [
			{ ...offline, revision: 0 as const },
			{ ...offline, code: "SAVED" as const },
			{ ...offline, startedAt: t },
			{ ...offline, lastAt: null },
			{ ...offline, first: null },
			{ ...offline, second },
			{ ...offline, first: { ...first, snapshotHash: "0".repeat(64) } },
			{ ...offline, first: { ...first, positions: second.positions } },
		])
			expect(wake(config, state, alarm, due)).toBe("INVALID_STATE");
		expect(wake(config, offline, alarm, due)).toBe("ADMIT");
		expect(offline.revision).toBe(12);
	});
});
