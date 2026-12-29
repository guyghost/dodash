import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { validClosure, validOpening } from "./early-closure.mjs";
import { earlyControl } from "./early-control-worker.mjs";
import { earlyQualification } from "./early-qualification.mjs";
import { earlyOwner } from "./early-worker.mjs";
import { createJournalStorage } from "./journal-node.mjs";

// Only the economic step is stubbed. Both durable writers and all pulse,
// alarm and STOP transitions are real. No market journal is manufactured.
vi.mock("./early-qualification.mjs", () => ({ earlyQualification: vi.fn() }));
const probe = Date.UTC(2026, 11, 29, 9, 32);
class Base {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
	}
}
const ns = { idFromName: (name) => name };
function context(id, path) {
	const storage = createJournalStorage(path);
	storage.sql.databaseSize = 4096;
	return { id, storage, blockConcurrencyWhile: (fn) => fn() };
}
async function closedPair(delta, paths = [], lose = false) {
	const a = context("P2.1z10-v1-qualification", paths[0]);
	const b = context("P2.1z10-v1-control", paths[1]);
	try {
		let time = probe + 13000,
			steps = 0,
			running = false;
		const step = async () => (++steps === 288 ? "SEALED" : "RUNNING");
		earlyQualification.mockReturnValueOnce({
			step,
			stop: async () => "COMPLETE",
		});
		const { AutonomousOwner } = earlyOwner(
			Base,
			Base,
			() => time + delta,
			() => ({
				storage: a.storage,
				box: {
					stopped: () => !running,
					openEngines: async () => {
						running = true;
						return {
							close: async () => {
								running = false;
							},
						};
					},
					destroy: async () => {
						running = false;
					},
				},
			}),
		);
		const ownerEnv = {
			OWNER: ns,
			VERSION: { id: randomUUID() },
			PROBE_AT: probe,
			IMAGE:
				"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f",
		};
		const owner = new AutonomousOwner(a, ownerEnv);
		const readOwner = () =>
			a.storage.sql.exec("SELECT * FROM early_owner").toArray()[0];
		const readControl = () =>
			b.storage.sql.exec("SELECT * FROM early_control").toArray()[0];
		const { EarlyControl } = earlyControl(Base, Base, () => time);
		let receipt, ticket;
		const controlEnv = {
			CONTROL: ns,
			PROBE_AT: probe,
			VERSION: { id: randomUUID() },
			OWNER: {
				qualify(input) {
					ticket = input;
					return owner.qualify(input);
				},
				observe: () => owner.observe(),
				pulse: (message) => owner.pulse(message),
				async stop() {
					receipt = await owner.stop();
					if (lose) throw Error("LOST");
					return receipt;
				},
			},
		};
		const control = new EarlyControl(b, controlEnv);
		expect((await control.start()).status).toBe("RUNNING");
		for (let i = 0; i < 288; i++) {
			time = (await a.storage.getAlarm()) - delta;
			await owner.alarm();
			time = await b.storage.getAlarm();
			await control.alarm();
		}
		expect(steps).toBe(288);
		expect(running).toBe(false);
		const o = readOwner(),
			c = readControl();
		expect(o).toMatchObject({
			phase: "STOPPED",
			opening: ticket.opening,
			controller: c.version,
			pulse: c.pulse,
			steps: 288,
			due: 0,
		});
		expect(receipt).toStrictEqual({
			status: "STOPPED",
			confirmed: true,
			owner: o.version,
			opening: o.opening,
			pulse: o.pulse,
			closing: o.closing,
		});
		expect(c.phase).toBe(lose ? "FAILED" : "STOPPED");
		if (!lose) {
			expect(c).toMatchObject({
				probe,
				opening: o.opening,
				owner: o.version,
				closing: o.closing,
				due: 0,
			});
			expect(o.started - c.started).toBe(delta);
			expect(o.finished - c.finished).toBe(delta);
		}
		expect(await a.storage.getAlarm()).toBeNull();
		expect(await b.storage.getAlarm()).toBeNull();
		const coldOwner = new AutonomousOwner(a, ownerEnv);
		expect(await coldOwner.observe()).toStrictEqual({
			status: "STOPPED",
			confirmed: true,
		});
		expect(await coldOwner.stop()).toStrictEqual(receipt);
		const coldControl = new EarlyControl(b, controlEnv);
		expect((await coldControl.inspect()).status).toBe(c.phase);
		await coldControl.alarm();
		expect(readOwner()).toEqual(o);
		expect(readControl()).toEqual(c);
	} finally {
		a.storage.close();
		b.storage.close();
	}
}
const offsets = [0, -1, 1, -10, 10];
it.each(offsets)(
	"V6-F1: 288 simulated steps, linked receipts and cold reads at offset %i ms",
	async (delta) => closedPair(delta),
);
it("V6-F1: a lost final response leaves the owner stopped but never promotes the control", async () =>
	closedPair(1, [], true));

it("V6-F1: strict private frames bind the two versions and three distinct event ids", () => {
	const ticket = { probe, controller: randomUUID(), opening: randomUUID() };
	const receipt = {
		status: "STOPPED",
		confirmed: true,
		owner: randomUUID(),
		opening: ticket.opening,
		pulse: randomUUID(),
		closing: randomUUID(),
	};
	expect(validOpening(ticket, receipt.owner, probe)).toBe(true);
	expect(validOpening({ ...ticket, extra: true }, receipt.owner, probe)).toBe(
		false,
	);
	expect(validOpening(ticket, receipt.owner, probe + 60000)).toBe(false);
	expect(validClosure(receipt, ticket, receipt.pulse)).toBe(true);
	const values = { ...ticket, ...receipt };
	const ids = ["controller", "owner", "opening", "pulse", "closing"];
	for (const [i, field] of ids.entries()) {
		for (const k of ids.slice(i + 1)) {
			const copy = { ...values, [k]: values[field] };
			const { probe, controller, ...r } = copy;
			expect(
				validClosure(
					r,
					{ probe, controller, opening: copy.opening },
					copy.pulse,
				),
			).toBe(false);
		}
	}
});

// Python is optional for the normal JS suite. Use the actual persisted rows,
// never a translation of the values by the test. Only stopped(), not Replay.
it.runIf(process.env.PAPER_EARLY_CROSS_CHECK === "1")(
	"V6-F2: Python accepts each real adapter pair, rejects crossed and unacknowledged closures",
	async () => {
		const dir = mkdtempSync(join(tmpdir(), "closure-"));
		try {
			const pairs = [];
			for (const delta of [...offsets, null]) {
				const paths = [
					join(dir, `owner-${delta}`),
					join(dir, `control-${delta}`),
				];
				await closedPair(delta ?? 0, paths, delta === null);
				pairs.push(paths);
			}
			const result = execFileSync(
				"python3",
				[
					"-B",
					"-c",
					`
from contextlib import closing
from pathlib import Path
import runpy, sqlite3, sys
stopped = runpy.run_path('early-check.py')['stopped']
def read(path):
    return closing(sqlite3.connect(Path(path).as_uri()+'?mode=ro&immutable=1',uri=True))
passed = refused = 0
for i, a in enumerate(sys.argv[1::2]):
    for j, b in enumerate(sys.argv[2::2]):
        with read(a) as owner, read(b) as control:
            try:
                stopped(owner, control)
            except ValueError as exc:
                if str(exc) != 'INVALID_JOURNAL' or (i == j and i < 5): raise
                refused += 1
            else:
                if i != j or i >= 5: raise AssertionError('UNEXPECTED_PAIR')
                passed += 1
print(passed,refused)
`,
					...pairs.flat(),
				],
				{ cwd: import.meta.dirname, encoding: "utf8", timeout: 5000 },
			);
			expect(result.trim()).toBe("5 31");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	},
	30000,
);
