import { createHash } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import {
	autonomousEgressWeight,
	autonomousPolicy,
	initialAutonomousNetwork,
	resolveAutonomousEgressBudget,
	resolveAutonomousNetwork,
	STOP_DAY,
	verifyAutonomousNetworkDeparture,
} from "@dodash/models";

// Collector-side interlock only. The caller supplies both a dedicated connection
// and the independently inspected allocation. No payment or dispatch capability.
const schema = [
	`CREATE TABLE network_head(id INTEGER PRIMARY KEY CHECK(id=1),run TEXT NOT NULL,routeHash TEXT NOT NULL,allocation TEXT NOT NULL,seq INTEGER NOT NULL,root TEXT NOT NULL) STRICT`,
	`CREATE TABLE network_log(seq INTEGER PRIMARY KEY CHECK(seq>0),key TEXT NOT NULL UNIQUE,body TEXT NOT NULL,root TEXT NOT NULL) STRICT`,
];
const reasons = new Set([
	"STOP",
	"RATE_LIMIT",
	"BUDGET",
	"WATCH_LOST",
	"UNCERTAIN",
	"INCOMPLETE",
	"INVALID_CONFIG",
	"INVALID_TIME",
	"INVALID_SOURCE",
	"INVALID_JOURNAL",
	"MISMATCH",
	"EXPIRED",
]);
const stamp = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const time = (t) => Number.isSafeInteger(t) && t >= 0 && t <= 8640000000000000;
function check(ok, code = "INVALID_JOURNAL") {
	if (!ok) throw Error(code);
}
function closed(fn) {
	try {
		return fn();
	} catch (error) {
		throw Error(
			reasons.has(error?.message) ? error.message : "INVALID_JOURNAL",
		);
	}
}
function transaction(db, write, fn) {
	check(!db.isTransaction);
	db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
	try {
		const result = fn();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}
function record(input, keys, code = "INVALID_JOURNAL") {
	check(
		input &&
			Object.getPrototypeOf(input) === Object.prototype &&
			Reflect.ownKeys(input).length === keys.length,
		code,
	);
	return Object.freeze(
		Object.fromEntries(
			keys.map((k) => {
				const property = Object.getOwnPropertyDescriptor(input, k);
				check(
					property?.enumerable &&
						Object.hasOwn(property, "value") &&
						!Object.is(property.value, -0),
					code,
				);
				return [k, property.value];
			}),
		),
	);
}
function binding(options) {
	const { run, routeHash, allocation: input } = options ?? {};
	check(
		run === "PAPER-C-20270131-v1" &&
			typeof routeHash === "string" &&
			/^[a-f0-9]{64}$/.test(routeHash) &&
			routeHash !== "0".repeat(64),
		"INVALID_CONFIG",
	);
	const allocation = record(
		input,
		[
			"egress",
			"actualEgress",
			"verified",
			"validFrom",
			"validUntil",
			"leaseUntil",
			"unitsPerMinute",
			"otherUnitsPerMinute",
			"costsKnown",
		],
		"BUDGET",
	);
	check(
		allocation.verified === true &&
			allocation.costsKnown === true &&
			allocation.egress === routeHash &&
			allocation.actualEgress === routeHash &&
			allocation.unitsPerMinute === 192 &&
			allocation.otherUnitsPerMinute === 0 &&
			time(allocation.validFrom) &&
			time(allocation.leaseUntil) &&
			time(allocation.validUntil) &&
			allocation.validFrom < allocation.leaseUntil &&
			allocation.leaseUntil <= allocation.validUntil,
		"BUDGET",
	);
	return { run, routeHash, allocation };
}
const attempt = (a) =>
	record(a, [
		"family",
		"productId",
		"slotAt",
		"generation",
		"revision",
		"parentHash",
		"reservedAt",
	]);
function vector(group) {
	check(Array.isArray(group) && group.length > 0 && group.length <= 8);
	check(Reflect.ownKeys(group).length === group.length + 1);
	return Array.from({ length: group.length }, (_, i) => {
		const p = Object.getOwnPropertyDescriptor(group, i);
		check(p?.enumerable && Object.hasOwn(p, "value"));
		return attempt(p.value);
	});
}
const slotKey = (a) => `${a.slotAt}:${a.family}:${a.productId}`;
function initial(identity) {
	return {
		seq: 0,
		root: stamp(["P2.1z5-v1", identity]),
		at: 0,
		prior: [],
		group: [],
		run: identity.run,
		claims: new Map(),
		reserved: 0,
		claimed: 0,
		units: 0,
		code: null,
	};
}
function budget(history, group, allocation, now) {
	const result = resolveAutonomousEgressBudget(history, group, allocation, now);
	check(result === "RESERVED", result);
	// The local port supplies one owner clock. Its own handoff/clock-skew
	// evidence is separate: this check authorizes neither a route nor a send.
	for (const a of group) {
		const verdict = verifyAutonomousNetworkDeparture(a, a.reservedAt, now, 0);
		check(verdict === "VALID", verdict);
	}
}
function advance(head, event, allocation) {
	const { type, at } = event;
	check(!head.code, head.code);
	check(time(at) && at >= head.at, "INVALID_TIME");
	if (type === "STOP") {
		check(reasons.has(event.code));
		return { key: "STOP", patch: { code: event.code } };
	}
	check(at >= allocation.validFrom, "BUDGET");
	check(at < allocation.leaseUntil, "EXPIRED");
	if (type === "RESERVE") {
		const group = vector(event.group);
		const slot = group[0].slotAt;
		check(
			time(slot) && time(group[0].reservedAt) && group[0].reservedAt <= at,
			"INVALID_TIME",
		);
		check(group[0].reservedAt >= allocation.validFrom, "BUDGET");
		check(at <= slot + autonomousPolicy.sendMs, "EXPIRED");
		check(!head.group.length || slot > head.group[0].slotAt, "BUDGET");
		// Only a validated RESULT narrows the uncertainty interval. Keep the
		// original vector intact for identity and replay, including delayed candles.
		const claims = new Map(),
			prior = [];
		for (const a of [...head.prior, ...head.group]) {
			const key = slotKey(a),
				state = head.claims.get(key);
			if (
				(state?.debitUntil ?? a.slotAt + autonomousPolicy.sendMs + 60000) <= at
			)
				continue;
			if (state) claims.set(key, state);
			prior.push(
				state?.phase === "ended" ? { ...a, sentAt: state.latestAt } : a,
			);
		}
		budget(prior, group, allocation, at);
		const reserved = head.reserved + group.length;
		check(reserved <= STOP_DAY.maxCandlePosts + STOP_DAY.maxL2Reads, "BUDGET");
		const units =
			head.units + group.reduce((n, a) => n + autonomousEgressWeight(a), 0);
		return {
			key: `reserve:${slot}`,
			patch: { prior, group, claims, reserved, units },
		};
	}
	const a = attempt(event.attempt),
		key = slotKey(a),
		claims = new Map(head.claims);
	if (type === "RESULT") {
		const pending = claims.get(key);
		check(pending?.phase === "pending" && same(pending.attempt, a));
		check(event.result?.type === "RESULT" && event.result.now === at);
		const confirmed = resolveAutonomousNetwork(pending, event.result);
		check(confirmed.phase === "ended", confirmed.code);
		claims.set(key, confirmed);
		return { key: `result:${key}`, patch: { claims } };
	}
	check(type === "CLAIM" && !claims.has(key));
	const entry = head.group.find((b) => slotKey(b) === key);
	check(entry);
	check(same(entry, a), "MISMATCH");
	check(at <= a.slotAt + autonomousPolicy.sendMs, "EXPIRED");
	// Recheck the whole group against the preceding tail, not against itself.
	budget(head.prior, head.group, allocation, at);
	// Replay the same pure guards with the stronger lower bound of the
	// collector claim. The earlier owner handoff is never a departure receipt.
	const run = head.run,
		routeHash = allocation.egress,
		keyHash = stamp([run, routeHash, a]);
	const reserved = resolveAutonomousNetwork(initialAutonomousNetwork(), {
		type: "OPEN",
		now: at,
		attempt: a,
		run,
		routeHash,
		keyHash,
	});
	const pending = resolveAutonomousNetwork(reserved, {
		type: "DISPATCH",
		now: at,
		keyHash,
	});
	check(pending.phase === "pending", pending.code);
	claims.set(key, pending);
	return { key: `claim:${key}`, patch: { claims, claimed: head.claimed + 1 } };
}
function step(head, event, allocation) {
	const { key, patch } = advance(head, event, allocation);
	const body = JSON.stringify(event),
		seq = head.seq + 1,
		root = stamp([head.root, seq, key, body]);
	return { key, body, head: { ...head, ...patch, at: event.at, seq, root } };
}
function summary({ reserved, claimed, units, code }) {
	return Object.freeze({
		reserved,
		claimed,
		units,
		stopped: code !== null,
		code,
	});
}

function connect(db, options) {
	const identity = binding(options),
		{ run, routeHash, allocation } = identity;
	const proof = JSON.stringify(allocation),
		genesis = initial(identity);
	const tables = () =>
		db
			.prepare(
				"SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
			)
			.all()
			.map((row) => row.sql);
	function integrity() {
		check(same(tables(), schema));
		check(db.prepare("PRAGMA synchronous").get().synchronous >= 2);
		const mode = db.prepare("PRAGMA journal_mode").get().journal_mode;
		check(mode !== "off" && (mode !== "memory" || db.location() === null));
	}
	transaction(db, true, () => {
		if (tables().length === 0) {
			for (const q of schema) db.exec(q);
			db.prepare("INSERT INTO network_head VALUES(1,?,?,?,0,?)").run(
				run,
				routeHash,
				proof,
				genesis.root,
			);
		}
		integrity();
	});
	const versions = db.prepare(
		"SELECT total_changes() AS changes,data_version AS version FROM pragma_data_version",
	);
	const headQuery = db.prepare(
		`SELECT *, instr(run||routeHash||allocation||root,char(0)) AS truncated,(SELECT max(seq) FROM network_log) AS last FROM network_head WHERE id=1`,
	);
	const records = db.prepare(
		`SELECT *,instr(key||body||root,char(0)) AS truncated FROM network_log WHERE seq>? ORDER BY seq`,
	);
	const insert = db.prepare("INSERT INTO network_log VALUES(?,?,?,?)");
	const update = db.prepare(
		"UPDATE network_head SET seq=?,root=? WHERE id=1 AND seq=? AND root=?",
	);
	// A new connection replays the complete journal. A live one checks only the
	// committed suffix of competing writers. Never trust a count as an allocation.
	function read(cursor, expected) {
		const meta = headQuery.get();
		check(
			meta &&
				!meta.truncated &&
				meta.seq === (meta.last ?? 0) &&
				meta.seq >= cursor.seq,
		);
		check(
			meta.run === run &&
				meta.routeHash === routeHash &&
				meta.allocation === proof,
			"MISMATCH",
		);
		const version = versions.get();
		// A change with no appended sequence (e.g. rewriting an old debit)
		// invalidates the cached tail, including on the same connection.
		let head =
			meta.seq === cursor.seq && !same(version, cursor.version)
				? genesis
				: cursor;
		if (expected) check(meta.seq >= expected.seq);
		if (meta.seq === cursor.seq) check(meta.root === cursor.root);
		for (const row of records.iterate(head.seq)) {
			check(!row.truncated && row.seq === head.seq + 1);
			const next = step(head, JSON.parse(row.body), allocation);
			check(
				row.key === next.key &&
					row.body === next.body &&
					row.root === next.head.root,
			);
			head = next.head;
			if (expected?.seq === head.seq) check(head.root === expected.root);
		}
		check(head.seq === meta.seq && head.root === meta.root);
		return { ...head, version };
	}
	let cursor = transaction(db, false, () => read(genesis));
	function append(event) {
		const saved = transaction(db, true, () => {
			integrity();
			const before = read(cursor);
			if (event.type === "STOP" && before.code) return { before };
			// Even a regressed clock cannot cancel a veto. The network model
			// retains its prior timestamp on INVALID_TIME and stays terminal.
			const invalidStop =
				event.type === "STOP" && (!time(event.at) || event.at < before.at);
			const committed = invalidStop
				? { type: "STOP", at: before.at, code: "INVALID_TIME" }
				: event;
			const { key, body, head } = step(before, committed, allocation);
			check(insert.run(head.seq, key, body, head.root).changes === 1);
			check(
				update.run(head.seq, head.root, before.seq, before.root).changes === 1,
			);
			return { before, expected: head };
		});
		// Reread the durable row and any following veto before releasing a claim.
		cursor = transaction(db, false, () => read(saved.before, saved.expected));
		if (event.type !== "STOP") check(!cursor.code, cursor.code);
		return cursor;
	}
	return Object.freeze({
		reserve(group, now) {
			return closed(() => {
				const entries = vector(group);
				append({ type: "RESERVE", at: now, group: entries });
				return Object.freeze(entries);
			});
		},
		claim(a, now) {
			return closed(() => {
				append({ type: "CLAIM", at: now, attempt: attempt(a) });
				return true;
			});
		},
		confirm(a, receipt) {
			return closed(() => {
				const result = record(receipt, [
					"type",
					"now",
					"routeHash",
					"keyHash",
					"sentAt",
					"skewMs",
				]);
				append({ type: "RESULT", at: result.now, attempt: attempt(a), result });
				return true;
			});
		},
		stop(code, now) {
			return closed(
				() =>
					append({
						type: "STOP",
						at: now,
						code: reasons.has(code) ? code : "UNCERTAIN",
					}).code,
			);
		},
		inspect() {
			return closed(() => {
				cursor = transaction(db, false, () => read(cursor));
				return summary(cursor);
			});
		},
	});
}
export function createNetworkStore(db, options) {
	return closed(() => connect(db, options));
}
