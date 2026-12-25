import { expect, it, vi } from "vitest";
import { loadShadowEngine } from "../../scripts/paper-stop-shadow-book.mjs";
import { advanceReconciliation } from "./reconcile-step.mjs";

vi.mock("../../scripts/paper-stop-shadow-book.mjs", () => ({
	loadShadowEngine: vi.fn(),
}));

it("V2: rejects invalid branches and unproved bytes before loading indicators or either book engine", async () => {
	const unproved = JSON.stringify({
		version: 1,
		scenario: "P2.1k",
		revision: 13,
		book: { arm: "C", revision: 13 },
	});
	for (const id of ["control", "crossing", "other", null]) {
		for (const input of [
			null,
			JSON.parse(unproved),
			Buffer.from(unproved),
			"{",
			unproved,
			"x".repeat(1_048_577),
		]) {
			await expect(advanceReconciliation(id, input)).rejects.toThrow(
				"INVALID_SNAPSHOT",
			);
		}
	}
	expect(loadShadowEngine).not.toHaveBeenCalled();
});
