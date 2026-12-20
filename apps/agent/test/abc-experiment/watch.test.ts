import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	ABC_EXPERIMENT as grid,
	ABC_EXPERIMENT_LOCAL_ID as runId,
} from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import { createSqliteStorage } from "../sqlite-storage.js";
import { experimentBatch } from "./fixture.js";
import { stageExperiment } from "./steps.js";
import { ExperimentStorage } from "./storage.js";
import { createExperimentWatch } from "./watch.js";

function setup() {
	const directory = mkdtempSync(join(tmpdir(), "experiment-watch-"));
	const path = join(directory, "run.sqlite");
	const writer = new DatabaseSync(path);
	const reader = new DatabaseSync(path, { readOnly: true });
	onTestFinished(() => {
		reader.close();
		writer.close();
		rmSync(directory, { recursive: true, force: true });
	});
	const store = new ExperimentStorage(writer);
	expect(store.initialize(() => grid.startAt - 1)).toBe("INIT_OK");
	const { db: alerts } = createSqliteStorage();
	return { writer, reader, store, alerts };
}

it("V4: la veille n’installe aucun schéma et refuse un journal partagé avec les livres", () => {
	const { writer, reader, alerts } = setup();
	expect(() => createExperimentWatch(alerts, writer, Date.now)).toThrow(
		"INVALID_READER",
	);
	expect(alerts.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
	expect(() => createExperimentWatch(reader, writer, Date.now)).toThrow(
		"INVALID_JOURNAL",
	);
});

it("V4: lecteur indépendant, reprise dédupliquée, résolution après commit A/B/C puis STOP", async () => {
	const { reader, store, alerts } = setup();
	let now = grid.firstClose;
	const clock = () => now;
	const open = () => createExperimentWatch(reader, alerts, clock);
	let watch = open();
	await watch.send("ENABLE");
	expect((await watch.send("TICK")).code).toBe("WAITING");
	now += 300_000;
	expect(await watch.send("TICK")).toMatchObject({
		code: "LATE",
		effect: "INCIDENT_OPENED",
		incident: { id: `${runId}:DELAY:1` },
	});
	watch = open();
	await watch.send("ENABLE");
	expect(await watch.send("TICK")).toMatchObject({
		code: "LATE",
		effect: "NONE",
	});
	const previous = store.read();
	if (typeof previous === "string") throw Error(previous);
	const batch = experimentBatch(0);
	const stages = await stageExperiment(previous, batch);
	expect(store.commit(previous, batch, stages, clock)).toBe("COMMIT_OK");
	expect(await watch.send("TICK")).toMatchObject({
		code: "ON_TIME",
		cursor: 1,
		effect: "RESOLVED",
	});
	expect(watch.events().map((e) => e.effect)).toEqual([
		"INCIDENT_OPENED",
		"RESOLVED",
	]);
	store.stop("halted");
	expect((await watch.send("TICK")).code).toBe("STOPPED");
}, 30_000);

it("V4: refuse les révisions désynchronisées et une identité non locale", async () => {
	const { reader, writer, alerts } = setup();
	const watch = createExperimentWatch(reader, alerts, () => grid.firstClose);
	await watch.send("ENABLE");
	writer.exec("UPDATE experiment_books SET revision=1 WHERE arm='C'");
	expect((await watch.send("TICK")).code).toBe("UNSYNCHRONIZED");
	writer.prepare("UPDATE experiment_control SET run_id=?").run(grid.runId);
	expect((await watch.send("TICK")).code).toBe("INVALID_EVIDENCE");
});
