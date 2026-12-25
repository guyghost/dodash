import {
	createStopInterlockActor,
	interlockTrialEvents,
	type PaperStopRestoreProof as Proof,
	resolveInterlockTrial,
	type StopInterlockExit,
} from "@dodash/models";

const runs = ["crossing", "control"] as const;
const schema = [
	`CREATE TABLE interlock_journal(runId TEXT NOT NULL CHECK(runId IN ('crossing','control')),seq INTEGER NOT NULL,event TEXT NOT NULL,state TEXT NOT NULL,PRIMARY KEY(runId,seq)) STRICT`,
	`CREATE TABLE interlock_exit(runId TEXT PRIMARY KEY CHECK(runId='crossing'),seq INTEGER NOT NULL,exit TEXT NOT NULL) STRICT`,
	`CREATE TABLE interlock_trial(id INTEGER PRIMARY KEY CHECK(id=1),post INTEGER NOT NULL,begin INTEGER NOT NULL,sync INTEGER NOT NULL,headers INTEGER NOT NULL,code TEXT NOT NULL) STRICT`,
];
function check(ok: unknown): asserts ok {
	if (!ok) throw Error("INVALID_INTERLOCK");
}
function verify(proof: Proof, index: 0 | 3) {
	for (const id of runs) {
		const { productId, position, revision } = interlockTrialEvents(id)[index];
		const actual = proof.positions[productId];
		check(proof.revision === revision && productId === "SOL-USD");
		check(
			position === null
				? actual === null
				: actual &&
						Object.keys(actual).length === 4 &&
						actual.side === position.side &&
						actual.quantity === position.quantity &&
						actual.enteredAt === position.enteredAt &&
						actual.stop === position.stop,
		);
	}
}

// Only the fixed synthetic tuple reaches XState. Compare the entire SQL prefix
// against it before extending the projection inside the caller's transaction.
function project(
	sql: SqlStorage,
	id: (typeof runs)[number],
	prefix: 0 | 2 | 3 | 4,
) {
	const rows = sql
		.exec<{ seq: number; event: string; state: string }>(
			"SELECT seq,event,state FROM interlock_journal WHERE runId=? ORDER BY seq LIMIT 5",
			id,
		)
		.toArray();
	check(rows.length === prefix);
	const actor = createStopInterlockActor().start();
	try {
		const events = interlockTrialEvents(id);
		let state = actor.getSnapshot().context.control;
		let seq = 0;
		const target = prefix === 0 ? 2 : prefix + 1;
		for (const event of events.slice(0, target)) {
			actor.send(event);
			const snapshot = actor.getSnapshot();
			const next = snapshot.context.control;
			check(snapshot.status !== "error");
			if (next === state) {
				check(
					event.type === "RESULT" &&
						id === "crossing" &&
						state.status === "closed",
				);
				continue;
			}
			const payload = JSON.stringify(event),
				control = JSON.stringify(next);
			const row = rows[seq++];
			if (row)
				check(
					row.seq === seq && row.event === payload && row.state === control,
				);
			else {
				check(
					sql.exec(
						"INSERT INTO interlock_journal VALUES(?,?,?,?)",
						id,
						seq,
						payload,
						control,
					).rowsWritten > 0,
				);
				if (state.exit === null && next.exit !== null)
					check(
						sql.exec(
							"INSERT INTO interlock_exit VALUES(?,?,?)",
							id,
							seq,
							JSON.stringify(next.exit),
						).rowsWritten > 0,
					);
			}
			state = next;
		}
		const saved = sql
			.exec<{ seq: number; exit: string }>(
				"SELECT seq,exit FROM interlock_exit WHERE runId=?",
				id,
			)
			.toArray();
		const exits: StopInterlockExit[] = [];
		if (state.exit) {
			check(
				saved.length === 1 &&
					saved[0]?.seq === seq &&
					saved[0].exit === JSON.stringify(state.exit),
			);
			exits.push(state.exit);
		} else check(saved.length === 0);
		return { seq, state, exits };
	} finally {
		actor.stop();
	}
}

// Recheck both complete journals, including the ignored late RESULT. Return the
// recorded exit itself, not the projection used as the independent oracle.
export function readInterlockExit(sql: SqlStorage) {
	const timing = sql
		.exec<{
			post: number;
			begin: number;
			sync: number;
			headers: number;
			code: string;
		}>("SELECT post,begin,sync,headers,code FROM interlock_trial WHERE id=1")
		.one();
	const crossing = project(sql, "crossing", 3),
		control = project(sql, "control", 4);
	check(
		timing.code === "MATCH" &&
			resolveInterlockTrial({ ...timing, crossing, control }) === "MATCH",
	);
	const row = sql
		.exec<{ exit: string }>(
			"SELECT exit FROM interlock_exit WHERE runId='crossing'",
		)
		.one();
	return JSON.parse(row.exit) as StopInterlockExit;
}

export function createInterlockTrial(
	storage: DurableObjectStorage,
	first: Proof,
) {
	const { sql } = storage;
	let prepared = false,
		started = false;
	let timing:
		| { post: number; begin: number; sync: number; headers: number }
		| undefined;
	return {
		async prepare() {
			verify(first, 0);
			storage.transactionSync(() => {
				// A second trial cannot adopt a previous reservation, even after eviction.
				for (const statement of schema) sql.exec(statement);
				for (const id of runs) project(sql, id, 0);
			});
			await storage.sync();
			prepared = true;
		},
		async observe<T>(
			send: () => Promise<Response>,
			signal: AbortSignal,
			receive: (r: Response) => Promise<T>,
		): Promise<T> {
			check(prepared && !started);
			started = true;
			signal.throwIfAborted();
			let active = true;
			let timer: ReturnType<typeof setTimeout> | undefined;
			let cancel = () => {};
			const aborted = new Promise<never>((_, reject) => {
				cancel = () => reject(Error("ABORTED"));
			});
			signal.addEventListener("abort", cancel, { once: true });
			try {
				const post = Date.now();
				// The first HTTP continuation timestamps headers and starts decoding, even
				// if the timer hasn't fired or SQLite is still flushing both BOOK rows.
				const http = send().then(async (response) => {
					const headers = Date.now();
					check(active && !signal.aborted);
					return { headers, value: await receive(response) };
				});
				const books = new Promise<void>((resolve) => {
					timer = setTimeout(resolve, 250);
				}).then(async () => {
					check(active && !signal.aborted);
					const begin = Date.now();
					storage.transactionSync(() => {
						for (const id of runs) project(sql, id, 2);
					});
					await storage.sync();
					return { begin, sync: Date.now() };
				});
				const [{ headers, value }, { begin, sync }] = await Promise.race([
					Promise.all([http, books]),
					aborted,
				]);
				signal.throwIfAborted();
				timing = { post, begin, sync, headers };
				return value;
			} finally {
				active = false;
				clearTimeout(timer);
				signal.removeEventListener("abort", cancel);
			}
		},
		async finish(second: Proof): Promise<string> {
			check(timing);
			const times = timing;
			timing = undefined;
			verify(second, 3);
			const code = storage.transactionSync(() => {
				const crossing = project(sql, "crossing", 3);
				const control = project(sql, "control", 3);
				const decision = resolveInterlockTrial({ ...times, crossing, control });
				check(
					sql.exec(
						"INSERT INTO interlock_trial VALUES(1,?,?,?,?,?)",
						times.post,
						times.begin,
						times.sync,
						times.headers,
						decision,
					).rowsWritten > 0,
				);
				return decision;
			});
			await storage.sync();
			console.log(
				JSON.stringify({ event: "INTERLOCK_TIMING", ...times, code }),
			);
			return code;
		},
	};
}
