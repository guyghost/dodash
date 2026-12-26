import { createStopMarketClockCloudActor } from "@dodash/models";
import { digest, frameEvent } from "./clock-cloud-validate.mjs";
import { genesis } from "./clock-cloud-wire.mjs";

const schema = [
	`CREATE TABLE IF NOT EXISTS clock_cloud_head(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,root TEXT NOT NULL) STRICT`,
	`CREATE TABLE IF NOT EXISTS clock_cloud_log(version INTEGER PRIMARY KEY CHECK(version BETWEEN 1 AND 502),kind TEXT NOT NULL,parts INTEGER NOT NULL CHECK(parts BETWEEN 1 AND 17),root TEXT NOT NULL) STRICT`,
	`CREATE TABLE IF NOT EXISTS clock_cloud_part(version INTEGER NOT NULL,part INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(version,part)) STRICT`,
	`CREATE TABLE IF NOT EXISTS clock_cloud_sale(id INTEGER PRIMARY KEY CHECK(id=1),seq INTEGER NOT NULL,identity TEXT NOT NULL UNIQUE,body TEXT NOT NULL) STRICT`,
];
const terminal = (s) => ["failed", "halted", "ended"].includes(s.status);
const expected = {
	RESERVE: "reserved",
	READY: "running",
	FRAME: "pending",
	SYNCED: "running",
	SEAL: "sealed",
	STOPPED: "ended",
	STOP: "halted",
	HALT: "halted",
	RECOVER: "halted",
	FAIL: "failed",
};
function check(ok, code = "INVALID_JOURNAL") {
	if (!ok) throw Error(code);
}
function fresh() {
	const actor = createStopMarketClockCloudActor().start();
	return {
		actor,
		state: actor.getSnapshot().context.control,
		version: 0,
		root: genesis,
		runtime: null,
		frames: [],
		seal: null,
		sale: null,
	};
}
function apply(ctx, cmd) {
	const { actor, state, frames } = ctx;
	check(
		!terminal(state) && Object.hasOwn(expected, cmd.type),
		"INVALID_SEQUENCE",
	);
	const { type, frame } = cmd;
	const event =
		type === "FRAME" || type === "SEAL"
			? frameEvent(state, frames, frame, type === "SEAL")
			: cmd;
	actor.send(event);
	const snap = actor.getSnapshot(),
		next = snap.context.control;
	check(snap.status === "active" && snap.value === next.status);
	check(
		next !== state && next.status === expected[type],
		["failed", "halted"].includes(next.status) ? next.code : "INVALID_SEQUENCE",
	);
	if (type === "FAIL") check(next.code === cmd.code, "INVALID_SEQUENCE");
	if (type === "READY") {
		const { node, platform, arch, bootId } = cmd;
		ctx.runtime = { node, platform, arch, bootId };
	}
	if (type === "FRAME") frames.push(frame);
	if (type === "SEAL") ctx.seal = frame;
	if (next.saleSeq !== state.saleSeq) {
		const { exit, fill } = next.relay;
		check(!ctx.sale && next.saleSeq === frame.seq && exit && fill);
		ctx.sale = {
			seq: frame.seq,
			identity: JSON.stringify([next.session, exit.productId, exit.enteredAt]),
			body: JSON.stringify({ exit, fill }),
		};
	}
	ctx.version++;
	ctx.root = digest([ctx.root, ctx.version, cmd, next]);
	ctx.state = next;
}
const partSize = 131072;
function pieces(raw) {
	// The protocol is canonical ASCII JSON. Keep every SQL row well below 2 MiB.
	check(!/[^\x20-\x7e]/.test(raw) && raw.length <= 2097216, "INVALID_FRAME");
	const out = [];
	for (let i = 0; i < raw.length; i += partSize)
		out.push(raw.slice(i, i + partSize));
	return out;
}
function command(type, frame) {
	const raw = JSON.stringify(frame);
	check(raw.length <= 2097152, "INVALID_FRAME");
	return { type, frame: JSON.parse(raw) };
}
function ack({ session, bootId, seq, digest }) {
	return { session, bootId, seq, digest };
}
export function createClockCloudStore(storage) {
	const sql = storage.sql;
	for (const statement of schema) sql.exec(statement);
	const all = (q, ...args) => {
		const rows = sql.exec(q, ...args).toArray();
		// Native SQLite readers may truncate at an embedded NUL. The journal
		// accepts ASCII only, so SQL byte lengths must match the JS strings.
		for (const row of rows) check(!row.truncated);
		return rows;
	};
	const write = (q, ...args) => check(sql.exec(q, ...args).rowsWritten > 0);
	function guard(ctx) {
		const [head] = all(
			"SELECT version,root,length(CAST(root AS BLOB))<>length(root) AS truncated FROM clock_cloud_head WHERE id=1",
		);
		check(
			ctx.version === 0
				? !head
				: head?.version === ctx.version && head.root === ctx.root,
		);
		const sales = all(
			"SELECT seq,identity,body,length(CAST(identity AS BLOB))<>length(identity) OR length(CAST(body AS BLOB))<>length(body) AS truncated FROM clock_cloud_sale LIMIT 2",
		);
		check(
			ctx.sale
				? sales.length === 1 &&
						sales[0].seq === ctx.sale.seq &&
						sales[0].identity === ctx.sale.identity &&
						sales[0].body === ctx.sale.body
				: !sales.length,
		);
	}
	const logs =
		"SELECT version,kind,parts,root,length(CAST(kind AS BLOB))<>length(kind) OR length(CAST(root AS BLOB))<>length(root) AS truncated FROM clock_cloud_log";
	const chunks =
		"SELECT version,part,body,length(CAST(body AS BLOB))<>length(body) AS truncated FROM clock_cloud_part";
	function audit() {
		const ctx = fresh();
		try {
			const rows = all(`${logs} ORDER BY version LIMIT 503`);
			const parts = all(`${chunks} ORDER BY version,part LIMIT 8535`);
			let offset = 0;
			for (const row of rows) {
				check(row.version === ctx.version + 1);
				let raw = "";
				for (let i = 0; i < row.parts; i++) {
					const piece = parts[offset++];
					check(
						piece?.version === row.version &&
							piece.part === i &&
							piece.body.length <= partSize &&
							(i === row.parts - 1 || piece.body.length === partSize),
					);
					raw += piece.body;
				}
				const cmd = JSON.parse(raw);
				check(JSON.stringify(cmd) === raw && cmd.type === row.kind);
				apply(ctx, cmd);
				check(ctx.root === row.root);
			}
			check(offset === parts.length);
			guard(ctx);
			return ctx;
		} catch {
			ctx.actor.stop();
			throw Error("INVALID_JOURNAL");
		}
	}
	function exportProof() {
		const ctx = audit();
		ctx.actor.stop();
		const { runtime, frames, seal, state } = ctx;
		return { session: state.session, runtime, frames, seal, state };
	}
	function checkEntry(ctx, cmd, parts) {
		const [row] = all(`${logs} WHERE version=?`, ctx.version);
		check(
			row?.kind === cmd.type &&
				row.parts === parts.length &&
				row.root === ctx.root,
		);
		const stored = all(`${chunks} WHERE version=? ORDER BY part`, ctx.version);
		check(
			stored.length === parts.length &&
				stored.every((p, i) => p.part === i && p.body === parts[i]),
		);
	}
	let live = null,
		busy = false;
	async function persist(ctx, cmd) {
		const before = { version: ctx.version, root: ctx.root, sale: ctx.sale };
		const parts = pieces(JSON.stringify(cmd));
		apply(ctx, cmd);
		const { version, root, sale } = ctx;
		storage.transactionSync(() => {
			guard(before);
			write(
				"INSERT INTO clock_cloud_log VALUES(?,?,?,?)",
				version,
				cmd.type,
				parts.length,
				root,
			);
			for (const [i, body] of parts.entries())
				write("INSERT INTO clock_cloud_part VALUES(?,?,?)", version, i, body);
			if (sale !== before.sale)
				write(
					"INSERT INTO clock_cloud_sale VALUES(1,?,?,?)",
					sale.seq,
					sale.identity,
					sale.body,
				);
			if (!before.version)
				write("INSERT INTO clock_cloud_head VALUES(1,?,?)", version, root);
			else
				write(
					"UPDATE clock_cloud_head SET version=?,root=? WHERE id=1 AND version=? AND root=?",
					version,
					root,
					before.version,
					before.root,
				);
			guard(ctx);
			checkEntry(ctx, cmd, parts);
		});
		await storage.sync();
		guard(ctx);
		checkEntry(ctx, cmd, parts);
		return parts;
	}
	// New instances may inspect or halt an interrupted run, never restart it.
	// A cache is valid only for this owner's uninterrupted writes. Rebuild the
	// complete history on sealing, destruction and every offline inspection.
	async function run(type, value) {
		check(!busy, "INVALID_SEQUENCE");
		if (type === "RESERVE") check(!live, "INVALID_SEQUENCE");
		const ending = ["STOP", "HALT", "RECOVER", "FAIL"].includes(type);
		if (!live && !ending && type !== "RESERVE") throw Error("INVALID_SEQUENCE");
		busy = true;
		try {
			if (!live || ending || type === "SEAL" || type === "STOPPED") {
				live?.actor.stop();
				live = audit();
			}
			const ctx = live;
			if (
				ending &&
				(terminal(ctx.state) || (ctx.version === 0 && type === "RECOVER"))
			)
				return ctx.state;
			if (type === "RESERVE") check(ctx.version === 0, "INVALID_SEQUENCE");
			let cmd;
			if (type === "RESERVE")
				cmd = {
					type,
					session: value,
					mode: value === "P2.1x-v1" ? "WALL" : "INJECTED",
				};
			else if (type === "READY") {
				check(
					value &&
						Object.keys(value).length === 4 &&
						["node", "platform", "arch", "bootId"].every((k) =>
							Object.hasOwn(value, k),
						),
					"INVALID_FRAME",
				);
				cmd = { type, ...value, protocol: "P2.1x-v1" };
			} else if (type === "FRAME" || type === "SEAL")
				cmd = command(type, value);
			else if (type === "STOPPED")
				cmd = { type, destroyed: true, verified: true };
			else if (type === "FAIL") cmd = { type, code: value };
			else cmd = { type };
			const parts = await persist(ctx, cmd);
			if (type === "FRAME") {
				// A failed sync leaves PENDING intact for recovery, without an ACK.
				const confirmed = ack(ctx.state);
				const pending = { version: ctx.version, root: ctx.root };
				await persist(ctx, { type: "SYNCED", ...confirmed });
				checkEntry(pending, cmd, parts);
				return ctx.state.ack;
			}
			if (type === "STOPPED" || type === "SEAL") return exportProof().state;
			return ctx.state;
		} catch (error) {
			live?.actor.stop();
			live = null;
			const code = error?.message;
			throw Error(
				[
					"INVALID_FRAME",
					"INVALID_SEQUENCE",
					"INVALID_TIME",
					"EXPIRED",
					"INCOMPLETE",
					"MISMATCH",
				].includes(code)
					? code
					: "INVALID_JOURNAL",
			);
		} finally {
			busy = false;
		}
	}
	return {
		reserve: (session) => run("RESERVE", session),
		ready: (runtime) => run("READY", runtime),
		accept: (frame) => run("FRAME", frame),
		seal: (frame) => run("SEAL", frame),
		stopped: () => run("STOPPED"),
		fail: (code) =>
			run(
				code === "INCOMPLETE"
					? "HALT"
					: code === "STOP"
						? "STOP"
						: code === "UNCERTAIN"
							? "RECOVER"
							: "FAIL",
				code,
			),
		recover: () => run("RECOVER"),
		read: () => exportProof().state,
		exportProof,
	};
}
