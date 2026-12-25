import { once } from "node:events";
import { advancePortfolioStep } from "./portfolio-step.mjs";

if (!process.send || process.argv.length !== 2) throw Error("INVALID_COMMAND");
const [snapshot] = await once(process, "message");
const start = process.hrtime.bigint();
const pending = advancePortfolioStep(snapshot, 16);
process.send({ type: "STARTED", start: String(start) });
const result = await pending;
process.send({ type: "DONE", end: String(process.hrtime.bigint()), result });
