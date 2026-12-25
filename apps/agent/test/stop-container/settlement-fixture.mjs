import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { readSettlementSource } from "./settlement-source.mjs";

// Only tests regenerate witnesses. The actual CLI consumes an immutable P2.1p directory.
export function createSettlementFixture(root) {
	const base = join(root, "base"),
		source = join(root, "source");
	for (const [name, ...args] of [
		["reconcile", base],
		["portfolio", join(base, "settlement.sqlite"), source],
	]) {
		execFileSync(
			process.execPath,
			[join(import.meta.dirname, `${name}-bench.mjs`), ...args],
			{ stdio: "pipe", timeout: 240000 },
		);
	}
	return readSettlementSource(source);
}
