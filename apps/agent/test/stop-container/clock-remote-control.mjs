import {
	initialStopMarketClockRemote,
	resolveStopMarketClockRemote,
} from "@dodash/models";

const schema = `CREATE TABLE IF NOT EXISTS clock_remote_control(seq INTEGER PRIMARY KEY CHECK(seq BETWEEN 1 AND 4),event TEXT NOT NULL,state TEXT NOT NULL) STRICT`;
const vetoSchema = `CREATE TABLE IF NOT EXISTS clock_remote_veto(id INTEGER PRIMARY KEY CHECK(id=1),code TEXT NOT NULL,at INTEGER NOT NULL) STRICT`;
const checkpointSchema = `CREATE TABLE IF NOT EXISTS clock_remote_checkpoint(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL) STRICT`;
const checkpointMode = "clock-remote-checkpoint";
const terminal = (s) => ["ended", "halted", "failed"].includes(s.status);
const fields = {
	TICK: [
		"probeAt",
		"scheduledTime",
		"now",
		"object",
		"mode",
		"version",
		"image",
	],
	READY: ["now", "startedAt", "bootId", "node", "platform", "arch", "image"],
	SEALED: ["now", "cloud"],
	STOPPED: ["now", "cloud", "destroyed", "inFlight", "alarm"],
	STOP: [],
	RECOVER: [],
	HALT: [],
	FAIL: ["code"],
};
const statuses = {
	TICK: "reserved",
	READY: "running",
	SEALED: "closing",
	STOPPED: "ended",
	STOP: "halted",
	HALT: "halted",
	RECOVER: "halted",
	FAIL: "failed",
};
function exact(value, names) {
	check(
		value &&
			Object.keys(value).length === names.length &&
			names.every((k) => Object.hasOwn(value, k)),
	);
}
function validateEvent(event) {
	check(typeof event?.type === "string" && Object.hasOwn(fields, event.type));
	exact(event, ["type", ...fields[event.type]]);
	if (Object.hasOwn(event, "cloud"))
		exact(event.cloud, [
			"mode",
			"session",
			"bootId",
			"status",
			"code",
			"seq",
			"digest",
			"ack",
			"saleSeq",
		]);
}
function check(ok) {
	if (!ok) throw Error("INVALID_PROOF");
}
// Also used by the independent reader: the snapshot alone is never evidence.
export function readClockRemoteControl(rows, profile = "clock-remote") {
	check(profile === "clock-remote" || profile === checkpointMode);
	check(Array.isArray(rows) && rows.length <= 4);
	let state = initialStopMarketClockRemote();
	for (const [i, row] of rows.entries()) {
		check(
			row.seq === i + 1 &&
				typeof row.event === "string" &&
				typeof row.state === "string" &&
				!terminal(state),
		);
		let event;
		try {
			event = JSON.parse(row.event);
		} catch {
			throw Error("INVALID_PROOF");
		}
		validateEvent(event);
		check(JSON.stringify(event) === row.event);
		const next = resolveStopMarketClockRemote(state, event, profile);
		check(
			next !== state &&
				next.status !== state.status &&
				next.status === statuses[event.type] &&
				JSON.stringify(next) === row.state,
		);
		if (event.type === "FAIL") check(next.code === event.code);
		state = next;
	}
	return state;
}
export function clockRemoteControl(storage, profile = "clock-remote") {
	check(profile === "clock-remote" || profile === checkpointMode);
	const { sql } = storage;
	sql.exec(schema);
	sql.exec(vetoSchema);
	if (profile === checkpointMode) sql.exec(checkpointSchema);
	function confirmCheckpoint(body) {
		const rows = sql
			.exec(
				`SELECT id,body,length(CAST(body AS BLOB))<>length(body) AS truncated FROM clock_remote_checkpoint LIMIT 2`,
			)
			.toArray();
		check(
			rows.length === 1 &&
				rows[0].id === 1 &&
				!rows[0].truncated &&
				rows[0].body === body,
		);
	}
	const vetoed = () =>
		sql.exec("SELECT 1 FROM clock_remote_veto LIMIT 1").toArray().length !== 0;
	// A lost RPC response can occur even after STOPPED committed. This separate
	// tombstone supersedes the immutable terminal without rewriting history.
	async function veto(code) {
		check(
			["EXPIRED", "UNCERTAIN", "INVALID_PROOF", "SHUTDOWN_FAILED"].includes(
				code,
			),
		);
		storage.transactionSync(() => {
			if (!vetoed())
				check(
					sql.exec(
						"INSERT INTO clock_remote_veto VALUES(1,?,?)",
						code,
						Date.now(),
					).rowsWritten > 0,
				);
		});
		await storage.sync();
		check(vetoed());
	}
	function rows() {
		const result = sql
			.exec(
				`SELECT seq,event,state,length(CAST(event AS BLOB))<>length(event) OR length(CAST(state AS BLOB))<>length(state) AS truncated FROM clock_remote_control ORDER BY seq LIMIT 5`,
			)
			.toArray();
		check(result.every((r) => !r.truncated));
		return result;
	}
	const read = () => readClockRemoteControl(rows(), profile);
	async function append(event, checkpoint) {
		const seal = profile === checkpointMode && event.type === "SEALED";
		check(
			seal
				? checkpoint &&
						typeof checkpoint === "object" &&
						!Array.isArray(checkpoint)
				: checkpoint === undefined,
		);
		const body = seal ? JSON.stringify(checkpoint) : undefined;
		if (seal) check(new TextEncoder().encode(body).length <= 4096);
		validateEvent(event);
		const forward = !["FAIL", "RECOVER", "HALT", "STOP"].includes(event.type);
		let committed;
		storage.transactionSync(() => {
			const prior = rows(),
				state = readClockRemoteControl(prior, profile);
			check(!terminal(state) && (!forward || !vetoed()));
			const next = resolveStopMarketClockRemote(state, event, profile);
			check(
				next.status === statuses[event.type] && next.status !== state.status,
			);
			committed = JSON.stringify(next);
			if (seal) {
				check(
					sql.exec("INSERT INTO clock_remote_checkpoint VALUES(1,?)", body)
						.rowsWritten === 1,
				);
				confirmCheckpoint(body);
			}
			check(
				sql.exec(
					"INSERT INTO clock_remote_control VALUES(?,?,?)",
					prior.length + 1,
					JSON.stringify(event),
					committed,
				).rowsWritten > 0,
			);
			check(JSON.stringify(read()) === committed);
		});
		await storage.sync();
		const confirmed = read();
		if (seal) confirmCheckpoint(body);
		check(JSON.stringify(confirmed) === committed && (!forward || !vetoed()));
		return confirmed;
	}
	return { read, append, veto, vetoed, confirmCheckpoint };
}
