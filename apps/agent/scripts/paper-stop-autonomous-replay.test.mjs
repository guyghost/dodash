import {
	appendFileSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createReplayVerifier } from "./paper-stop-autonomous-replay.mjs";
import {
	injectedManifest as manifest,
	injectedRoot as root,
} from "./paper-stop-autonomous-replay-injected.mjs";
import { clockSimulation } from "./paper-stop-market-clock-injected.mjs";
import { runInjectedMarketClock } from "./paper-stop-market-clock-runner.mjs";
import { relayDigest as hash, T } from "./paper-stop-market-relay-fixture.mjs";
import { computeMarketWindow } from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

const clean = [];
afterEach(async () => {
	for (const fn of clean.reverse()) await fn();
	clean.length = 0;
});
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "autonomous-replay-")),
		file = join(dir, "confirmed.jsonl");
	clean.push(() => rmSync(dir, { recursive: true, force: true }));
	let head = root,
		seq = 0;
	function append(event, payload = null, ackAt = event.now) {
		head = hash([head, ++seq, event, null, payload]);
		const row = {
			seq,
			head,
			event,
			state: null,
			payload,
			manifest,
			generation: 1,
		};
		appendFileSync(file, `${JSON.stringify(row)}\n`, { mode: 0o600 });
		if (ackAt !== null)
			appendFileSync(file, `${JSON.stringify({ seq, head, time: ackAt })}\n`);
		return { seq, head };
	}
	function verifier(extra = {}) {
		const v = createReplayVerifier({
			module: new URL(
				"./paper-stop-autonomous-replay-injected.mjs",
				import.meta.url,
			),
			source: { file },
			manifest,
			generation: 1,
			root,
			deadline: T + 2000000,
			now: () => T + 1000000,
			...extra,
		});
		clean.push(v.close);
		return v;
	}
	return { dir, file, append, verifier };
}
it("V4 starts C1→C12 at START; a confirmed C14 with one sale agrees with cold replay, never with a PUBLISH-only ending", async () => {
	const { dir, file, append, verifier } = fixture();
	const { step } = await computeMarketWindow(
		T + 60000,
		windowCandles(T + 60000, 12),
		dir,
	);
	const clock = clockSimulation(),
		early = verifier({ now: () => clock.sample().now });
	let prefix,
		tip,
		published,
		sales = 0;
	const result = await runInjectedMarketClock(
		dir,
		clock,
		undefined,
		async (kind, data) => {
			if (kind !== "RELAY") return;
			const { event, payload } = data;
			tip = append(event, payload, clock.sample().now);
			if (event.fill) sales++;
			if (event.type === "START") prefix = early.checkpoint(tip.seq);
			if (event.type === "PUBLISH")
				published = { ...tip, bookHash: event.hash };
		},
	);
	expect(result.state.code).toBe("PASS");
	expect(sales).toBe(1);
	expect(await prefix).toMatchObject({
		status: "following",
		checkpoint: { seq: 1, bookHash: hash(step.book) },
	});
	expect(tip.seq).toBe(published.seq + 1);
	const target = { ...tip, bookHash: published.bookHash },
		original = readFileSync(file);
	const partialFile = join(dir, "truncated.jsonl");
	const records = original.toString().trimEnd().split("\n");
	writeFileSync(
		partialFile,
		`${records.slice(0, 2 * published.seq).join("\n")}\n`,
		{ mode: 0o600 },
	);
	const partial = verifier({ source: { file: partialFile } });
	expect(await partial.checkpoint(published.seq)).toMatchObject({
		status: "following",
		checkpoint: published,
	});
	expect(await partial.freeze(published)).toMatchObject({
		status: "halted",
		code: "INCOMPLETE",
	});
	const checked = await early.freeze(target);
	expect(checked).toMatchObject({
		status: "checked",
		code: "CHECKED",
		checkpoint: target,
	});
	const cold = verifier();
	expect((await cold.freeze(target)).checkpoint).toEqual(checked.checkpoint);
	expect(readFileSync(file).equals(original)).toBe(true);
	// Rewriting only an old ACK leaves the entire economic chain untouched.
	const changed = verifier({ source: { file: partialFile } });
	expect((await changed.checkpoint(1)).code).toBe("CHECKPOINT");
	const first = JSON.parse(records[1]);
	records[1] = JSON.stringify({ ...first, time: first.time + 1 });
	writeFileSync(partialFile, `${records.join("\n")}\n`);
	expect((await changed.freeze(target)).code).toBe("MISMATCH");
}, 300000);
it.each([
	["missing receipt", null, "UNCERTAIN"],
	["pre-commit confirmation", T - 1, "UNCERTAIN"],
	["future confirmation", T + 1000001, "UNCERTAIN"],
])("V4 rejects %s", async (_, ack, code) => {
	const { append, verifier } = fixture();
	append({ type: "START", now: T }, null, ack);
	expect((await verifier().checkpoint(1)).code).toBe(code);
});
it("V4 refuses an old generation before launching C", async () => {
	const { append, verifier } = fixture();
	append({ type: "START", now: T });
	expect((await verifier({ generation: 2 }).checkpoint(1)).code).toBe(
		"INVALID_JOURNAL",
	);
});
it("V4 refuses a gap before launching C", async () => {
	const { append, verifier } = fixture();
	append({ type: "START", now: T });
	expect((await verifier().checkpoint(2)).code).toBe("INCOMPLETE");
});
it("V4 refuses an omitted sale before launching C", async () => {
	const { append, verifier, file } = fixture();
	append({ type: "START", now: T });
	append({ type: "BOOK", now: T + 1, fill: { fee: 1 } });
	writeFileSync(file, readFileSync(file, "utf8").replace('{"fee":1}', "null"));
	expect((await verifier().checkpoint(2)).code).toBe("MISMATCH");
});
it("V4 STOP preempts an outstanding child and queued freeze, notifying once", async () => {
	const calls = [];
	const { verifier, append } = fixture(),
		tip = append({ type: "START", now: T });
	const v = verifier({ onVeto: (code) => calls.push(code) });
	const a = v.checkpoint(1),
		b = v.freeze({ ...tip, bookHash: root });
	await Promise.resolve();
	v.stop();
	expect((await a).code).toBe("STOP");
	expect((await b).code).toBe("STOP");
	await v.close();
	expect(calls).toEqual(["STOP"]);
});
