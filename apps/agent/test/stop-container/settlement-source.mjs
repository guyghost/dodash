import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import {
	ABC_PROTOCOL,
	initialStopPortfolio,
	resolveStopPortfolio,
} from "@dodash/models";
import { observe } from "./portfolio-bench.mjs";
import { portfolioProof } from "./portfolio-step.mjs";

const ids = ["control", "eth", "xrp", "both", "shallow"];
const eth = "ETH-USD",
	xrp = "XRP-USD";
const digest = (...parts) =>
	createHash("sha256").update(JSON.stringify(parts)).digest("hex");
function check(ok) {
	if (!ok) throw Error("INVALID_SETTLEMENT_SOURCE");
}

// Only the candle context and the observation clock may advance on the flat step.
function accounting({
	closeAt,
	revision,
	previousIndicators,
	previousMark,
	...rest
}) {
	return rest;
}
function proofs(raw15, raw16) {
	const book = portfolioProof(raw15, 15),
		next = portfolioProof(raw16, 16);
	const a = JSON.parse(raw15).book,
		b = JSON.parse(raw16).book;
	check(
		next.closeAt === book.closeAt + ABC_PROTOCOL.intervalMs &&
			same(a.equity, b.equity) &&
			same(a.exposure, b.exposure),
	);
	for (const id of ABC_PROTOCOL.products) {
		const p = a.pockets[id],
			q = b.pockets[id];
		check(p.pending === null && same(accounting(p), accounting(q)));
		check(
			id === eth || id === xrp
				? p.portfolio.positionQuantity > 0 &&
						p.protection.side === "LONG" &&
						p.enteredAt === p.protection.enteredAt
				: p.portfolio.positionQuantity === 0 && p.protection === null,
		);
	}
	return { book, next };
}

// Independent P2.1p oracle: do not infer a delivery, depth or trigger from
// the journal being audited. In particular a valid alternate BOOK is a conflict.
function replay(id, { book, next }, verify) {
	check(ids.includes(id));
	const slot = next.closeAt;
	const hitEth = ["eth", "both", "shallow"].includes(id),
		hitXrp = ["xrp", "both", "shallow"].includes(id);
	let state = initialStopPortfolio(),
		seq = 0,
		chain = digest(id);
	function apply(event) {
		const prior = state;
		state = resolveStopPortfolio(state, event);
		check(state !== prior && state.status !== "failed");
		const key =
			event.type === "BOOK"
				? JSON.stringify([
						event.productId,
						event.revision,
						event.generation,
						event.slotAt,
					])
				: event.type;
		const raw = JSON.stringify(event),
			saved = JSON.stringify(state);
		chain = digest(chain, ++seq, key, raw, saved);
		verify?.journal(id, seq, key, raw, saved);
		if (state.exits.length > prior.exits.length) {
			const exit = state.exits.at(-1);
			verify?.exit(
				id,
				seq,
				exit.productId,
				exit.side,
				exit.enteredAt,
				JSON.stringify(exit),
			);
		}
	}
	apply({ type: "PUBLISH", trialId: id, book, publishedAt: slot - 1 });
	apply({ type: "BEGIN", now: slot });
	const token = state.token;
	apply(observe(eth, slot, hitEth, id === "shallow"));
	apply(observe(xrp, slot, hitXrp, false));
	apply({
		type: "RESULT",
		parent: book.hash,
		token,
		book: next,
		publishedAt: slot + 3000,
	});
	check(
		state.status ===
			(id === "control"
				? "accepted"
				: id === "shallow"
					? "halted"
					: "reconcileRequired"),
	);
	check(
		same(
			state.exits.map((e) => e.productId),
			{ control: [], eth: [eth], xrp: [xrp], both: [eth, xrp], shallow: [xrp] }[
				id
			],
		),
	);
	verify?.head(id, seq, JSON.stringify(state), chain);
	return state;
}
export function expectedPortfolioState(id, raw15, raw16) {
	return replay(id, proofs(raw15, raw16));
}

function audit(db, pair) {
	db.exec("PRAGMA trusted_schema=OFF; BEGIN");
	check(db.prepare("PRAGMA integrity_check").get().integrity_check === "ok");
	// Pin the three STRICT CREATE statements from portfolio-store, including
	// keys and collations. Views, triggers and foreign tables are not sources.
	const schema = db
		.prepare(
			"SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
		)
		.all();
	check(
		digest(...schema.map((row) => row.sql)) ===
			"f447f8a2bcfc190e7c16697e2e4daaa6a011297268d187ccec704c10480daf93",
	);
	check(!db.prepare("PRAGMA foreign_key_check").get());
	// Compare all text in SQLite: Node's SQLite reader truncates TEXT at NUL.
	// Exact cardinalities also exclude any foreign trial and surplus output.
	function verifier(table, columns, count) {
		check(db.prepare(`SELECT count(*) n FROM ${table}`).get().n === count);
		const where = columns
			.split(" ")
			.map((column) => `${column}=?`)
			.join(" AND ");
		const match = db.prepare(`SELECT 1 FROM ${table} WHERE ${where}`);
		return (...values) => check(match.get(...values));
	}
	const verify = {
		head: verifier("portfolio_head", "id seq state digest", 5),
		journal: verifier("portfolio_journal", "id seq eventKey event state", 25),
		exit: verifier("portfolio_exit", "id seq productId side enteredAt exit", 5),
	};
	return Object.fromEntries(ids.map((id) => [id, replay(id, pair, verify)]));
}
function file(dir, name, max) {
	const path = join(dir, name),
		stat = lstatSync(path);
	check(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= max);
	return path;
}
export function readSettlementSource(dir) {
	try {
		check(lstatSync(dir).isDirectory());
		const raw15 = readFileSync(file(dir, "15.json", 1048576), "utf8");
		const raw16 = readFileSync(file(dir, "16.json", 1048576), "utf8");
		const pair = proofs(raw15, raw16);
		const path = file(dir, "portfolio.sqlite", 4194304);
		for (const suffix of ["-wal", "-shm", "-journal"])
			check(!lstatSync(path + suffix, { throwIfNoEntry: false }));
		// A WAL-mode file can create auxiliary files even for read-only readers.
		const header = readFileSync(path);
		check(header[18] === 1 && header[19] === 1);
		const db = new DatabaseSync(path, { readOnly: true });
		try {
			return { raw15, raw16, scenarios: audit(db, pair) };
		} finally {
			db.close();
		}
	} catch {
		throw Error("INVALID_SETTLEMENT_SOURCE");
	}
}
