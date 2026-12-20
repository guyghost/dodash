// Offline: node packages/backtest/scripts/generate-abc-demo.mjs
// Node >=22.15, built workspace dependencies and SWI-Prolog. No market source.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { replayDemo } from "./abc-demo-replay.mjs";

const json = await replayDemo();
writeFileSync(
	new URL("../../../apps/dashboard/src/abc/demo.json", import.meta.url),
	json,
);
console.log(
	`${JSON.parse(json).batches.length} batches, ${Buffer.byteLength(json)} bytes, SHA256 ${createHash("sha256").update(json).digest("hex")}`,
);
