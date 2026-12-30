import { afterEach, expect, it, vi } from "vitest";
import * as admission from "./early-admission.mjs";
import { roles } from "./early-admission-codec.mjs";
import { runEarlyHandoff as run } from "./early-handoff.mjs";
import * as journal from "./journal-node.mjs";

const all = ["AUDITOR", ...roles, "OBSERVER"];
const authorization = "NOT_AUTHORIZED";
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

// Keep the real authority, signature checks and SQLite transactions. Only inspect
// operation counts and schema on close, not the contents of the admission.
function trace(failSync = false) {
	const create = journal.createJournalStorage;
	const open = admission.createEarlyAdmission;
	const events = [];
	vi.spyOn(journal, "createJournalStorage").mockImplementation((...args) => {
		const storage = create(...args);
		const close = storage.close;
		storage.close = () => {
			try {
				const db = storage.db;
				events.push(
					db
						.prepare("SELECT name FROM sqlite_master WHERE type='table'")
						.all()
						.map((row) => row.name),
				);
				events.push(
					db
						.prepare(
							"SELECT count(*) AS n FROM early_admission WHERE spent IS NOT NULL",
						)
						.get().n,
				);
			} finally {
				close();
			}
		};
		if (failSync)
			vi.spyOn(storage, "sync")
				.mockResolvedValueOnce(undefined)
				.mockRejectedValueOnce(Error("hidden detail"));
		return storage;
	});
	vi.spyOn(admission, "createEarlyAdmission").mockImplementation((options) => {
		const port = open(options);
		return Object.fromEntries(
			Object.entries(port).map(([name, fn]) => [
				name,
				async (...args) => {
					const result = await fn(...args);
					events.push([name, result !== null]);
					return result;
				},
			]),
		);
	});
	return events;
}

it("K2: twelve synthetic roles, one in-memory admission, authenticated restore, no reuse or genesis", async () => {
	const events = trace();
	const fetch = vi.fn(() => {
		throw Error("NO_NETWORK");
	});
	vi.stubGlobal("fetch", fetch);
	const genesis = vi.spyOn(admission, "consumeEarlyGenesis");
	expect(await run()).toEqual({
		scenario: "NOMINAL",
		phase: "complete",
		reason: null,
		missing: [],
		injectedMs: 0,
		measuredMs: null,
		marginMs: 240000,
		authorization,
	});
	expect(journal.createJournalStorage).toHaveBeenCalledWith();
	expect(events).toEqual([
		["challenge", true],
		["admit", true],
		["restore", true],
		["challenge", false],
		["early_admission"],
		1,
	]);
	expect(genesis).not.toHaveBeenCalled();
	expect(fetch).not.toHaveBeenCalled();
});

it.each(all)("K2: withholding %s blocks delivery", async (role) => {
	const events = trace();
	const report = await run(`MISSING_${role}`);
	expect(report).toMatchObject({
		phase: "failed",
		reason: "INCOMPLETE",
		missing: role === "AUDITOR" ? all : [role],
		authorization,
	});
	expect(events).toEqual(
		role === "AUDITOR" ? [] : [["challenge", true], ["early_admission"], 0],
	);
});

it.each([
	"INVENTORY",
	"PROOF",
	"SIGNATURE",
	"COMMAND",
	"STALE_OBSERVER",
	"BUDGET",
])("K2: rejects %s before spending the challenge", async (scenario) => {
	const events = trace();
	expect(await run(scenario)).toMatchObject({
		phase: "failed",
		reason: "INVALID_PROOF",
		authorization,
	});
	expect(events).toEqual(
		scenario === "INVENTORY"
			? []
			: [["challenge", true], ["early_admission"], 0],
	);
});

it("K2: a veto during collection overrides the already checked STOP signature", async () => {
	const events = trace();
	expect(await run("VETO")).toMatchObject({
		phase: "halted",
		reason: "STOP",
		missing: ["APPROVAL", "OBSERVER"],
		authorization,
	});
	expect(events).toEqual([["challenge", true], ["early_admission"], 0]);
});

it("K2: uncertain sync after consumption is neither a success nor retried", async () => {
	const events = trace(true);
	const report = await run();
	expect(report).toMatchObject({
		phase: "failed",
		reason: "UNCERTAIN",
		authorization,
	});
	expect(JSON.stringify(report)).not.toContain("hidden detail");
	expect(events).toEqual([
		["challenge", true],
		["admit", false],
		["early_admission"],
		1,
	]);
});

it.each([
	["NOMINAL", 239999, 1, null],
	["NOMINAL", 240000, 0, "EXPIRED"],
	["NOMINAL", 240001, -1, "EXPIRED"],
	["SHORT_WATCH", 60000, 240000, "INVALID_TIME"],
	["SHORT_WATCH", 60001, 239999, null],
	["SHORT_WATCH", 299999, 1, null],
	["SHORT_WATCH", 300000, 0, "EXPIRED"],
])(
	"K2: %s + %i ms respects both deadlines before SQLite admission",
	async (scenario, delay, marginMs, reason) => {
		const events = trace();
		expect(await run(scenario, delay)).toEqual({
			scenario,
			phase: reason ? "failed" : "complete",
			reason,
			missing: [],
			injectedMs: delay,
			measuredMs: null,
			marginMs,
			authorization,
		});
		expect(events.filter((event) => event[0] === "admit")).toHaveLength(
			reason ? 0 : 1,
		);
	},
);
