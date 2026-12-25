import { once } from "node:events";
import { computeRestoreStep } from "../../scripts/paper-stop-collector-engine.mjs";
import { syntheticCollectorResponses } from "../../scripts/paper-stop-collector-fixture.mjs";

// One local IPC request. The engine validates the pinned revision before computing.
if (!process.send || process.argv.length !== 2) throw Error("INVALID_COMMAND");
const [snapshot] = await once(process, "message");
const responses = syntheticCollectorResponses(
	13,
	Date.UTC(2026, 11, 23, 12, 1),
);
const start = process.hrtime.bigint();
const pending = computeRestoreStep(13, snapshot, responses);
process.send({ type: "STARTED", start: String(start) });
const result = await pending;
process.send({ type: "DONE", end: String(process.hrtime.bigint()), result });
