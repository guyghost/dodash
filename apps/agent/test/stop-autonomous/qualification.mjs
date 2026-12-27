import { DurableObject } from "cloudflare:workers";
import { qualificationWorker } from "./qualification-worker.mjs";

const { AutonomousOwner, worker } = qualificationWorker(DurableObject);

export { AutonomousOwner, worker as default };
