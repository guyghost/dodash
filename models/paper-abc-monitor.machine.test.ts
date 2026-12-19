import { expect, it } from "vitest";
import { createActor } from "xstate";
import {
	availablePaperAbcMonitorEvents,
	canSimulate,
	type PaperAbcMonitorEvent,
} from "./paper-abc-monitor.js";
import { paperAbcMonitorMachine } from "./paper-abc-monitor.machine.js";

function demo() {
	const actor = createActor(paperAbcMonitorMachine).start();
	const current = () => actor.getSnapshot().context;
	const send = (type: PaperAbcMonitorEvent["type"]) => {
		actor.send({ type });
		expect(actor.getSnapshot().value).toBe(current().status);
		return current();
	};
	return { actor, current, send };
}

it("V1 : le curseur durable reste indépendant de l'inspection historique, sans commande réelle", () => {
	const { actor, current } = demo();
	const before = current();
	expect(before).toMatchObject({
		status: "healthy",
		code: "HEALTHY",
		cursor: 96,
		now: Date.UTC(2027, 1, 2, 8, 1),
		simulationId: 1,
		comparable: true,
		history: [],
	});
	for (const type of [
		"SELECT_CLOSE",
		"SELECT_PRODUCT",
		"STOP",
		"RESET",
		"TICK",
	]) {
		actor.send({ type, cursor: 2 } as unknown as PaperAbcMonitorEvent);
		expect(current()).toBe(before);
	}
});

it("V2 : avertissement dédupliqué, escalade sur la même occurrence, reprise via la réserve", () => {
	const { send } = demo();
	const late = send("SIMULATE_DELAY");
	expect(late).toMatchObject({
		status: "warning",
		code: "LATE",
		delayMs: 300000,
		cursor: 96,
		comparable: true,
	});
	expect(send("SIMULATE_DELAY").history).toBe(late.history);
	expect(send("LOAD_DEMO").history).toBe(late.history);
	const missed = send("SIMULATE_MISSED_WAKE");
	expect(missed).toMatchObject({
		code: "LAG_LIMIT",
		status: "critical",
		cursor: 96,
		delayMs: 900000,
		incident: { key: late.incident?.key, openedAt: late.now },
	});
	expect(send("SIMULATE_DELAY").now).toBe(missed.now);
	expect(send("SIMULATE_MISSED_WAKE").history).toBe(missed.history);
	const restored = send("RESTORE_SYNC");
	expect(restored).toMatchObject({
		cursor: 100,
		status: "healthy",
		incident: null,
		now: missed.now,
		lastClose: missed.now,
	});
	expect(restored.history.map((entry) => entry.type)).toEqual([
		"OPENED",
		"ESCALATED",
		"RESOLVED",
	]);
	expect(send("RESTORE_SYNC")).toBe(restored);
});

it("V2 : remplacement sans fausse résolution puis resynchronisation de la clôture commune", () => {
	const { send } = demo();
	const late = send("SIMULATE_DELAY");
	const desync = send("SIMULATE_DESYNC");
	expect(desync).toMatchObject({
		code: "UNSYNCHRONIZED",
		comparable: false,
		now: late.now,
		cursor: 96,
	});
	expect(desync.history.at(-1)).toMatchObject({
		type: "REPLACED",
		previousKey: late.incident?.key,
		key: desync.incident?.key,
	});
	expect(send("RESTORE_SYNC")).toMatchObject({
		code: "HEALTHY",
		cursor: 98,
		now: late.now,
		comparable: true,
	});
	const only = send("SIMULATE_DESYNC");
	expect(send("RESTORE_SYNC")).toMatchObject({
		cursor: only.cursor,
		now: only.now,
		comparable: true,
	});
});

it("V2 : arrêt stable en lecture seule, RESET_DEMO distinct d'une résolution", () => {
	const { send, current } = demo();
	const first = current();
	const stopped = send("SIMULATE_STOP");
	expect(stopped).toMatchObject({
		status: "halted",
		code: "HALTED",
		comparable: true,
		lastClose: first.lastClose,
	});
	expect(availablePaperAbcMonitorEvents(stopped)).toEqual(["RESET_DEMO"]);
	for (const event of [
		"SIMULATE_DELAY",
		"SIMULATE_MISSED_WAKE",
		"LOAD_DEMO",
		"RESTORE_SYNC",
		"RESTART_DEMO",
	] as const)
		expect(send(event)).toBe(stopped);
	const reset = send("RESET_DEMO");
	expect(reset).toMatchObject({
		status: "healthy",
		simulationId: 2,
		now: first.now,
		cursor: 96,
		incident: null,
	});
	expect(reset.history.map((entry) => entry.type)).toEqual(["OPENED", "RESET"]);
	send("SIMULATE_DESYNC");
	expect(send("SIMULATE_STOP")).toMatchObject({
		status: "halted",
		comparable: false,
	});
});

it("V2 : une preuve invalide impose une nouvelle simulation explicite", () => {
	const { actor, send, current } = demo();
	actor.send({ type: "LOAD_DEMO", now: NaN });
	const failed = current();
	expect(failed).toMatchObject({
		status: "failed",
		code: "INVALID_EVIDENCE",
		comparable: false,
	});
	expect(send("RESTORE_SYNC")).toBe(failed);
	expect(send("RESTART_DEMO")).toBe(failed);
	expect(send("RESET_DEMO").simulationId).toBe(2);
});

it("V2 : historique local borné, 144 lots sans dépassement, redémarrage sans partager les alertes", () => {
	const { actor, current, send } = demo();
	const other = demo();
	for (let index = 0; index < 12; index++) {
		const missed = send("SIMULATE_MISSED_WAKE");
		expect(canSimulate(missed, "RESTORE_SYNC")).toBe(true);
		expect(send("RESTORE_SYNC").cursor).toBe(100 + 4 * index);
	}
	const ended = current();
	expect(ended).toMatchObject({
		cursor: 144,
		status: "ended",
		comparable: true,
		incident: null,
		nextClose: null,
	});
	expect(ended.history).toHaveLength(20);
	expect(send("SIMULATE_MISSED_WAKE")).toBe(ended);
	expect(actor.getSnapshot().can({ type: "RESTART_DEMO" })).toBe(true);
	const fresh = send("RESTART_DEMO");
	expect(fresh).toMatchObject({
		cursor: 96,
		simulationId: 2,
		status: "healthy",
	});
	expect(fresh.history.at(-1)?.type).toBe("RESTARTED");
	expect(fresh.history).toHaveLength(20);
	expect(other.current()).toMatchObject({
		simulationId: 1,
		cursor: 96,
		history: [],
	});
});
