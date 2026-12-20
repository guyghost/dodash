import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	ABC_PILOT,
	ABC_REHEARSAL_ID,
	createPaperAbcActivation,
} from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import { rehearsalDossier } from "../../../../models/paper-abc-activation.fixture.ts";
import { responses } from "../abc-pilot-replies.js";
import { activationMetrics } from "./economy.js";
import {
	createActivationRehearsal,
	createActivationWatch,
	readActivationWatch,
} from "./rehearsal.js";
import { ActivationStorage } from "./storage.js";

const at = ABC_PILOT.startAt - 3600000;
const arm = (key: string) => ({
	type: "ARM" as const,
	runId: ABC_REHEARSAL_ID,
	human: true,
	key,
});
function setup() {
	const dir = mkdtempSync(join(tmpdir(), "abc-rehearsal-"));
	const path = join(dir, "simulation.sqlite");
	const connections: DatabaseSync[] = [];
	function open(file = path, readOnly = false) {
		const db = new DatabaseSync(file, { readOnly });
		connections.push(db);
		return db;
	}
	onTestFinished(() => {
		for (const db of connections) if (db.isOpen) db.close();
		rmSync(dir, { recursive: true, force: true });
	});
	return { open, path };
}
it("V2: lost initialization acknowledgment is reconciled once; a second controller cannot overwrite it", async () => {
	const { open } = setup();
	const db = open();
	const storage = new ActivationStorage(db);
	const read = () => rehearsalDossier(at);
	const now = () => at;
	const initialize = vi.fn<typeof storage.initialize>((...args) => {
		expect(storage.initialize(...args)).toBe("INIT_OK");
		throw Error("ACK_LOST");
	});
	const controller = createPaperAbcActivation({
		read,
		now,
		initialize,
		readControl: (seal) => new ActivationStorage(open()).readControl(seal),
		stop: () => storage.stop(),
		tick: async () => {
			throw Error("UNEXPECTED");
		},
	});
	const other = createActivationRehearsal(open(), now, read);
	await other.send({ type: "PREPARE" });
	const command = arm((await controller.send({ type: "PREPARE" })).seal!.key);
	const [first, second] = await Promise.all([
		controller.send(command),
		other.send(command),
	]);
	expect(first.code).toBe("RECOVERED");
	expect(second.code).toBe("CONFLICT");
	expect(initialize).toHaveBeenCalledOnce();
	expect(
		db.prepare("SELECT count(*) n FROM activation_books WHERE revision=0").get()
			?.n,
	).toBe(3);
});
it("V2: tombstone survives a reconciled RESET and denies the same rehearsal", async () => {
	const { open } = setup();
	const db = open();
	const controller = createActivationRehearsal(
		db,
		() => at,
		() => rehearsalDossier(at),
	);
	await controller.send({ type: "STOP" });
	await controller.send({ type: "RESET", human: true, reconciled: true });
	const command = arm((await controller.send({ type: "PREPARE" })).seal!.key);
	expect((await controller.send(command)).code).toBe("STOPPED");
	expect(db.prepare("SELECT count(*) n FROM activation_books").get()?.n).toBe(
		0,
	);
});
it("V3/V4: real Tau on injected candles, cold controller resume, independent deduplicated alerts and STOP", async () => {
	const { open, path } = setup();
	let now = at;
	const clock = () => now;
	const read = vi.fn(() => rehearsalDossier(at));
	let db = open();
	let controller = createActivationRehearsal(db, clock, read);
	expect((await controller.tick([])).state).toBe("idle");
	const seal = (await controller.send({ type: "PREPARE" })).seal!;
	expect((await controller.send(arm(seal.key))).code).toBe("INIT_OK");
	expect(read).toHaveBeenCalledTimes(3);
	const reader = open(path, true),
		alerts = open(":memory:");
	expect(() => createActivationWatch(reader, db, seal, clock)).toThrow(
		"INVALID_JOURNAL",
	);
	expect(readActivationWatch(reader, { ...seal, key: "foreign" })).toBeNull();
	const observe = () => createActivationWatch(reader, alerts, seal, clock);
	let watch = observe();
	await watch.send("ENABLE");
	expect((await watch.send("TICK")).code).toBe("WAITING");
	now = ABC_PILOT.firstClose + 300000;
	expect(await watch.send("TICK")).toMatchObject({
		code: "LATE",
		effect: "INCIDENT_OPENED",
	});
	watch = observe();
	await watch.send("ENABLE");
	expect(await watch.send("TICK")).toMatchObject({
		code: "LATE",
		effect: "NONE",
	});
	for (const i of [0, 1, 2]) {
		if (i) {
			db.close();
			db = open();
			controller = createActivationRehearsal(db, clock, read, seal);
			expect((await controller.tick([])).state).toBe("recovering");
			expect((await controller.send({ type: "RECOVER" })).state).toBe(
				"waiting",
			);
			now = ABC_PILOT.firstClose + i * 300000 + 60000;
		}
		expect((await controller.tick(responses(i))).code).toBe("COMMIT_OK");
		expect(await watch.send("TICK")).toMatchObject({
			code: "ON_TIME",
			cursor: i + 1,
			effect: i ? "NONE" : "RESOLVED",
		});
		expect(activationMetrics(db)?.cursor).toBe(i + 1);
	}
	expect(read).toHaveBeenCalledTimes(3);
	expect(watch.events().map((r) => r.effect)).toEqual([
		"INCIDENT_OPENED",
		"RESOLVED",
	]);
	expect(watch.events()[0]?.incident?.id).toContain(ABC_REHEARSAL_ID);
	const report = activationMetrics(db);
	expect(report?.arms.A.pnl).toBe(-49.68956507170515);
	await controller.send({ type: "STOP" });
	expect((await watch.send("TICK")).code).toBe("STOPPED");
	expect(activationMetrics(db)).toEqual(report);
}, 60000);
