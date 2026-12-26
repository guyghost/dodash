import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

const hash = (v) =>
	createHash("sha256").update(JSON.stringify(v)).digest("hex");
const digest = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
function check(ok, code = "INVALID_JOURNAL") {
	if (!ok) throw Error(code);
}
check(
	process.send &&
		typeof globalThis.fetch === "undefined" &&
		!process.permission.has("fs.write"),
);
let source,
	binding,
	adapter,
	previous = null,
	tip = null,
	published = false,
	complete = false;
const prefix = [];
// The store adapter validates the native chain. Pin every receipt and payload
// as well, including evidence not present in the book or native journal head.
async function read(seq) {
	const rows = await adapter.readReplay(source, seq);
	check(Array.isArray(rows) && rows.length === seq, "INCOMPLETE");
	let last = 0;
	for (const [index, row] of rows.entries()) {
		check(row?.seq === index + 1, "INCOMPLETE");
		check(
			row.manifest === binding.manifest &&
				row.generation === binding.generation &&
				digest(row.head),
		);
		check(Number.isSafeInteger(row.event?.now) && row.event.now >= last);
		check(
			row.head ===
				hash([
					rows[index - 1]?.head ?? binding.root,
					row.seq,
					row.event,
					row.state,
					row.payload,
				]),
			"MISMATCH",
		);
		check(
			Number.isSafeInteger(row.ackAt) &&
				row.ackAt >= row.event.now &&
				row.ackAt >= last,
			"UNCERTAIN",
		);
		last = row.ackAt;
		if (index < prefix.length) check(hash(row) === prefix[index], "MISMATCH");
	}
	return rows;
}
async function advance({ seq, freeze, asOf }) {
	const from = prefix.length,
		parent = tip?.head ?? binding.root;
	check(seq >= from && Number.isSafeInteger(seq));
	const rows = await read(seq);
	check(Number.isSafeInteger(asOf) && rows.at(-1).ackAt <= asOf, "UNCERTAIN");
	for (const row of rows.slice(from)) {
		check(!complete, "MISMATCH");
		const stamp = hash(row),
			{ head, ackAt } = row;
		const replay = await adapter.replayStep(previous, row, source);
		check(
			replay?.head === head &&
				digest(replay.bookHash) &&
				typeof replay.published === "boolean" &&
				typeof replay.complete === "boolean",
			"MISMATCH",
		);
		previous = replay.state;
		published ||= replay.published;
		complete = replay.complete;
		prefix.push(stamp);
		tip = { seq: row.seq, head, bookHash: replay.bookHash, ackAt };
	}
	if (freeze) {
		await previous?.engine?.close();
		await read(seq);
	}
	return { tip, from, parent, complete: published && complete };
}
let chain = Promise.resolve();
process.on("message", (message) => {
	chain = chain
		.then(async () => {
			if (!binding) {
				binding = message.binding;
				check(isAbsolute(message.file));
				source = { file: message.file };
				adapter = message.injected
					? await import("./paper-stop-autonomous-replay-injected.mjs")
					: await import("./paper-stop-autonomous-audit.mjs");
				check(
					binding.root ===
						(message.injected
							? adapter.injectedRoot
							: hash([
									"P2.1z-v1",
									(await import("@dodash/models")).initialPaperStopAutonomous(),
								])),
				);
				return;
			}
			process.send({ id: message.id, ...(await advance(message)) });
		})
		.catch((error) => {
			const code = [
				"INCOMPLETE",
				"MISMATCH",
				"INVALID_JOURNAL",
				"UNCERTAIN",
			].includes(error?.message)
				? error.message
				: "MISMATCH";
			process.send({ id: message.id, error: code });
		});
});
process.on("disconnect", () => process.exit(1));
