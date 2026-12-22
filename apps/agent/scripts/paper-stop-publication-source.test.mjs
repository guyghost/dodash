import {
	copyFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	buildAutonomyPlan,
	initialPaperStopAutonomy,
	resolvePaperStopAutonomy,
	STOP_DAY,
} from "@dodash/models";
import {
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
import * as witness from "./paper-stop-autonomy-source.mjs";
import * as transport from "./paper-stop-autonomy-storage.mjs";
import { simulateAutonomy } from "./paper-stop-autonomy-transport.mjs";
import * as day from "./paper-stop-day-storage.mjs";
import { publicationSource } from "./paper-stop-publication-source.mjs";

const {
	completed: { head, tip },
} = JSON.parse(
	readFileSync(
		new URL(
			"../../../docs/analysis/evidence-paper-stop-autonomy-2026-12-22.json",
			import.meta.url,
		),
		"utf8",
	),
);
const steps = Array.from({ length: 288 }, (_, i) => ({
	book: { revision: i + 1 },
}));
const cancelled = [
	{ action: "CANCEL", productId: "ETH-USD" },
	{ action: "CANCEL", productId: "XRP-USD" },
];
const plan = buildAutonomyPlan(
	Array.from({ length: 1448 }, (_, i) => {
		const batch = Math.floor(i / 6),
			slotAt =
				STOP_DAY.firstDueAt +
				batch * STOP_DAY.intervalMs +
				((i % 6) + 1) * 5000;
		return {
			productId: STOP_DAY.products[i % 4],
			slotAt,
			revision: batch + 1,
			shared: slotAt % 15000 === 0,
		};
	}),
);
const source = { head, plan, missing: 4, cancelled };
const expected = [];
let terminal, template;
function folder() {
	const dir = mkdtempSync(join(tmpdir(), "stop-publication-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

// Stand in for the expensive pinned witnesses, not the event reader. Build a
// real SQLite trace in one transaction using P2.1g's queue, not its sorted oracle.
beforeAll(() => {
	const dir = mkdtempSync(join(tmpdir(), "stop-publication-template-"));
	template = join(dir, "trace.db");
	const db = new DatabaseSync(template);
	try {
		db.exec(
			"BEGIN; CREATE TABLE autonomy_log(seq INTEGER PRIMARY KEY,event TEXT,head TEXT); CREATE TABLE autonomy_control(id INTEGER PRIMARY KEY,seq INTEGER,head TEXT,state TEXT)",
		);
		const insert = db.prepare("INSERT INTO autonomy_log VALUES(?,?,?)");
		let state = initialPaperStopAutonomy(),
			seq = 0;
		function append(event) {
			state = resolvePaperStopAutonomy(state, event, plan);
			insert.run(
				++seq,
				JSON.stringify(event),
				event.type === "FINISH" ? tip : null,
			);
			if (event.type === "RESULT") {
				const { index, now, outcome } = event;
				expected.push({ index, now, outcome });
			}
			return state;
		}
		append({ type: "SIMULATE", now: STOP_DAY.firstDueAt - 1 });
		simulateAutonomy({ snapshot: () => ({ state }), append }, source);
		terminal = { head: tip, seq, state };
		db.prepare("INSERT INTO autonomy_control VALUES(1,?,?,?)").run(
			seq,
			tip,
			JSON.stringify(state),
		);
		db.exec("COMMIT");
	} finally {
		db.close();
	}
	return () => rmSync(dir, { recursive: true, force: true });
});
afterEach(() => vi.restoreAllMocks());
function fixture() {
	const file = join(folder(), "trace.db");
	copyFileSync(template, file);
	const ledger = {
		snapshot: vi.fn(() => ({ head, state: { status: "ended" }, steps })),
		close: vi.fn(),
	};
	const relay = { snapshot: vi.fn(() => terminal), close: vi.fn() };
	vi.spyOn(witness, "autonomySource").mockResolvedValue(source);
	vi.spyOn(day, "openDayJournal").mockReturnValue(ledger);
	vi.spyOn(transport, "openAutonomyJournal").mockReturnValue(relay);
	return { file, ledger, relay, run: () => publicationSource("day.db", file) };
}

describe("P2.1h V2 — pinned, read-only publication evidence", () => {
	it("never creates missing files or repairs a corrupt day journal", async () => {
		const dir = folder(),
			file = join(dir, "day.db"),
			transportFile = join(dir, "transport.db");
		await expect(publicationSource(file, transportFile)).rejects.toThrow();
		expect(existsSync(file)).toBe(false);
		writeFileSync(file, "not a journal");
		await expect(publicationSource(file, transportFile)).rejects.toThrow();
		expect(readFileSync(file, "utf8")).toBe("not a journal");
		expect(existsSync(transportFile)).toBe(false);
	});
	it("rejects an incomplete transport journal without recovering the in-flight reservation", async () => {
		const file = join(folder(), "transport.db");
		vi.spyOn(witness, "autonomySource").mockResolvedValue(source);
		vi.spyOn(day, "openDayJournal").mockReturnValue({
			snapshot: () => ({ head, state: { status: "ended" }, steps }),
			close: vi.fn(),
		});
		const writer = transport.createAutonomyJournal(file, plan, head);
		try {
			writer.append({ type: "SIMULATE", now: STOP_DAY.firstDueAt - 1 });
			writer.append({ type: "RESERVE", index: 0, now: plan[0].sendAt });
			const before = readFileSync(file);
			await expect(publicationSource("day.db", file)).rejects.toThrow(
				"INVALID_TRANSPORT",
			);
			expect(readFileSync(file).equals(before)).toBe(true);
			expect(writer.snapshot().state.inFlight).toEqual([0]);
		} finally {
			writer.close();
		}
	});
	it("keeps every receipt in event order, not dispatch order, without adding cancelled slots or changing the database", async () => {
		const { file, relay, ledger, run } = fixture();
		const bytes = readFileSync(file);
		const result = await run();
		expect(day.openDayJournal).toHaveBeenCalledWith("day.db", true);
		expect(transport.openAutonomyJournal).toHaveBeenCalledWith(
			file,
			plan,
			head,
			true,
		);
		expect(result).toEqual({
			head,
			tip,
			plan,
			steps,
			results: expected,
			cancelled,
		});
		expect(result.results).toHaveLength(2600);
		expect(result.results.some((r, i) => r.index !== i)).toBe(true);
		expect(result.results.filter((r) => r.outcome === "UNAVAILABLE")).toEqual([
			expect.objectContaining({ index: 4 }),
		]);
		expect(readFileSync(file).equals(bytes)).toBe(true);
		expect(ledger.close).toHaveBeenCalledOnce();
		expect(relay.close).toHaveBeenCalledOnce();
	});
	it("rejects a changed day head between the handoff replay and step extraction", async () => {
		const { ledger, run } = fixture();
		ledger.snapshot.mockReturnValueOnce({
			head: "other",
			state: { status: "ended" },
			steps,
		});
		await expect(run()).rejects.toThrow("INVALID_DAY");
		expect(ledger.close).toHaveBeenCalledOnce();
		expect(transport.openAutonomyJournal).not.toHaveBeenCalled();
	});
	it("refuses another self-consistent terminal tip", async () => {
		const { relay, run } = fixture();
		relay.snapshot.mockReturnValueOnce({ ...terminal, head: "a".repeat(64) });
		await expect(run()).rejects.toThrow("INVALID_TRANSPORT");
		expect(relay.close).toHaveBeenCalledOnce();
	});
	it("propagates a concurrent replacement caught by the journal after the SQL read", async () => {
		const { relay, run } = fixture();
		relay.snapshot.mockReturnValueOnce(terminal).mockImplementationOnce(() => {
			throw Error("CONFLICT");
		});
		await expect(run()).rejects.toThrow("CONFLICT");
		expect(relay.close).toHaveBeenCalledOnce();
	});
	it.each([
		`UPDATE autonomy_control SET head='other'`,
		`UPDATE autonomy_control SET state='{}'`,
		"DELETE FROM autonomy_log WHERE seq=5",
		`UPDATE autonomy_log SET event=json_set(event,'$.index',1) WHERE seq=2`,
		`UPDATE autonomy_log SET event=json_set(event,'$.now',0) WHERE seq=6`,
		`UPDATE autonomy_log SET event=json_set(event,'$.outcome','UNAVAILABLE') WHERE seq=6`,
		`UPDATE autonomy_log SET head='other' WHERE seq=5202`,
	])(
		"rejects a mismatched raw view even after a successful journal check: %s",
		async (sql) => {
			const { file, relay, run } = fixture();
			const db = new DatabaseSync(file);
			try {
				db.exec(sql);
			} finally {
				db.close();
			}
			await expect(run()).rejects.toThrow(/INVALID_TRACE|INVALID_TRANSPORT/);
			expect(relay.close).toHaveBeenCalledOnce();
		},
	);
});
