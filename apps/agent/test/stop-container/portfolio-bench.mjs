import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { advancePortfolioStep, portfolioProof } from "./portfolio-step.mjs";
import { openStopPortfolio } from "./portfolio-store.mjs";
import { runStopChild } from "./stop-child.mjs";

const ids = ["control", "eth", "xrp", "both", "shallow"];
const eth = "ETH-USD",
	xrp = "XRP-USD";
const clock = () => process.hrtime.bigint();
function source(path) {
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		return db
			.prepare(
				"SELECT snapshot FROM reconcile_journal WHERE id='crossing' AND seq=2",
			)
			.get()?.snapshot;
	} finally {
		db.close();
	}
}
export function observe(productId, slotAt, hit, shallow) {
	const isEth = productId === eth;
	const bid = isEth ? (hit ? 2369 : 2370) : hit ? 2.313 : 2.315;
	const level = (px) => [
		{ px: String(px), sz: shallow ? "0.01" : "1000", n: 1 },
	];
	return {
		type: "BOOK",
		productId,
		revision: 15,
		generation: 1,
		slotAt,
		sentAt: slotAt + 1,
		receivedAt: slotAt + (isEth ? 30 : 40),
		raw: {
			coin: isEth ? "ETH" : "XRP",
			time: slotAt + 5,
			levels: [level(bid), level(isEth ? bid + 1 : 2.32)],
		},
	};
}
// Never retain an actor or a SQLite handle between two contacts.
function apply(path, id, seq, event) {
	const db = openStopPortfolio(path, id);
	try {
		assert.equal(db.append(seq, event), "APPLIED");
		assert.equal(db.append(seq, event), "DUPLICATE");
		const row = db.read();
		assert.equal(row.seq, seq + 1);
		return row.state;
	} finally {
		db.close();
	}
}
export async function runPortfolioBench(input, dir) {
	assert.equal(process.versions.node.split(".")[0], "22", "NODE_22_REQUIRED");
	const raw = source(input);
	const base = portfolioProof(raw, 14);
	mkdirSync(dir, { mode: 0o700 });
	const path = join(dir, "portfolio.sqlite");
	const first = await advancePortfolioStep(raw, 15);
	const book = portfolioProof(first.snapshot, 15);
	const slotAt = book.closeAt + 300000;
	const tokens = new Map();
	for (const trialId of ids) {
		const watching = apply(path, trialId, 0, {
			type: "PUBLISH",
			trialId,
			book,
			publishedAt: slotAt - 1,
		});
		assert.equal(watching.status, "watching");
		const computing = apply(path, trialId, 1, { type: "BEGIN", now: slotAt });
		assert.equal(computing.status, "computing");
		tokens.set(trialId, computing.token);
	}
	let observedAt;
	const { start, end, result } = await runStopChild(
		new URL("./portfolio-child.mjs", import.meta.url),
		first.snapshot,
		() => {
			for (const id of ids) {
				const a = apply(
					path,
					id,
					2,
					observe(
						eth,
						slotAt,
						["eth", "both", "shallow"].includes(id),
						id === "shallow",
					),
				);
				assert.equal(a.locals[xrp].status, "computing");
				const b = apply(
					path,
					id,
					3,
					observe(xrp, slotAt, ["xrp", "both", "shallow"].includes(id), false),
				);
				assert.equal(b.status, "computing");
			}
			observedAt = clock();
		},
	);
	const next = portfolioProof(result.snapshot, 16);
	const delivered = clock();
	const scenarios = ids.map((id) => {
		const state = apply(path, id, 4, {
			type: "RESULT",
			parent: book.hash,
			token: tokens.get(id),
			book: next,
			publishedAt: slotAt + 3000,
		});
		assert.equal(
			state.status,
			id === "control"
				? "accepted"
				: id === "shallow"
					? "halted"
					: "reconcileRequired",
		);
		assert.deepEqual(
			state.exits.map((e) => e.productId),
			{ control: [], eth: [eth], xrp: [xrp], both: [eth, xrp], shallow: [xrp] }[
				id
			],
		);
		assert.equal(state.book.hash, id === "control" ? next.hash : book.hash);
		if (id === "shallow")
			assert.equal(state.locals[eth].code, "INSUFFICIENT_DEPTH");
		return {
			id,
			status: state.status,
			code: state.code,
			revision: state.book.revision,
			exits: state.exits,
			positions: Object.fromEntries(
				Object.entries(state.locals).map(([k, v]) => [k, v.position]),
			),
		};
	});
	for (const [rev, data] of [
		[15, first.snapshot],
		[16, result.snapshot],
	])
		writeFileSync(join(dir, `${rev}.json`), data, { flag: "wx", mode: 0o600 });
	return {
		protocol: "P2.1p",
		hashes: [base.hash, book.hash, next.hash],
		fills: first.operations.map(({ product, settlement: s }) => ({
			product,
			price: s.price,
			fee: s.fee,
			quantity: s.quantity,
			executedAt: s.executedAt,
		})),
		scenarios,
		timing: {
			computeMs: Number(end - start) / 1e6,
			observationsSavedMs: Number(observedAt - start) / 1e6,
			deliveryMs: Number(delivered - start) / 1e6,
			savedBeforeEnd: observedAt < end,
		},
	};
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	if (
		process.argv.length !== 4 ||
		process.argv.slice(2).some((x) => !x || x.startsWith("-"))
	)
		throw Error("INVALID_COMMAND");
	console.log(
		JSON.stringify(
			await runPortfolioBench(process.argv[2], process.argv[3]),
			null,
			2,
		),
	);
}
