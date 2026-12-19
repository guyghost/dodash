import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { onTestFinished, test } from "vitest";

const run = (...args) =>
	spawnSync(
		process.execPath,
		[
			fileURLToPath(new URL("./paper-execution-audit.mjs", import.meta.url)),
			...args,
		],
		{ encoding: "utf8" },
	);
function assertInvalid(result) {
	assert.equal(result.status, 1);
	assert.deepEqual(JSON.parse(result.stderr), {
		state: "failed",
		reason: "INVALID_EXPORT",
	});
	assert.equal(result.stdout, "");
}
test("V5 export invalide : échec fermé sans rapport partiel", () => {
	assertInvalid(
		run(fileURLToPath(new URL("../package.json", import.meta.url))),
	);
});
test("V1/V5 archive du 13 décembre : trois non-contacts, soldes réconciliés et aucune attribution inventée", () => {
	const result = run(
		"--archive",
		fileURLToPath(
			new URL(
				"../../../docs/analysis/evidence-paper-2026-12-13/",
				import.meta.url,
			),
		),
	);
	assert.equal(result.status, 0, result.stderr);
	const { coverage, checks, segments, scope } = JSON.parse(result.stdout);
	assert.equal(scope, "OBSERVED_INTENTIONS_ONLY");
	assert.equal(coverage.confirmed, 56);
	assert.equal(coverage.attributed, 0);
	assert.equal(
		checks.filter((c) => c.timing === "EARLY_CONFIRMATION").length,
		37,
	);
	assert.equal(checks.filter((c) => c.firstDivergence).length, 4);
	assert.deepEqual(
		checks.filter((c) => c.contact === false).map((c) => c.productId),
		["XRP-USD", "XRP-USD", "SOL-USD"],
	);
	assert.equal(checks.filter((c) => c.reason === "UNKNOWN_STOP").length, 9);
	assert.equal(segments.length, 4);
	assert.ok(
		segments.every(
			(s) => s.status === "RECONCILED" && s.version === "UNKNOWN_VERSION",
		),
	);
	assert.equal(
		segments.reduce((n, s) => n + s.stats.all.closes, 0),
		28,
	);
	assert.equal(
		segments.reduce((n, s) => n + s.stats.all.net, 0).toFixed(2),
		"-30.01",
	);
});

test("C1 métadonnées de version uniquement en mode paper", async () => {
	const { default: config } = await import("../cloudflare.config.ts");
	assert.deepEqual(config({ mode: "paper" }).worker.env.CF_VERSION_METADATA, {
		type: "version-metadata",
	});
	assert.equal(
		config({ mode: "live" }).worker.env.CF_VERSION_METADATA,
		undefined,
	);
});

const author = { version: "6e00b0ec-e9d6-407d-aa2e-6aafe2c55350", sha: null };
const productId = "BTC-USD";
const candle = {
	observationId: "obs-1",
	productId,
	start: 1000,
	intervalMs: 1000,
	open: 101,
	high: 103,
	low: 99,
	close: 102,
};
function row(cycleId, fillAuthor = author) {
	const clientOrderId = `order-${cycleId}`;
	const evidence = {
		state: "sealed",
		origin: {
			agent: "btc-usd--multi",
			session: "book",
			productId,
			cycleId,
			at: 1000,
			author,
			configuration: "a".repeat(64),
			convention: "IMMEDIATE",
			history: "TRUNCATED",
		},
		decision: {
			author,
			positionBefore: 0,
			decisionClose: 1000,
			intervalMs: 1000,
			makerFeeBps: 1,
			feeBps: 10,
			slippageBps: 0,
			priorStop: null,
			order: {
				clientOrderId,
				side: "BUY",
				type: "LIMIT",
				quantity: 1,
				limitPrice: 100,
			},
		},
		fill: {
			author: fillAuthor,
			clientOrderId,
			fillId: `fill-${cycleId}`,
			exchangeOrderId: `exchange-${cycleId}`,
			quantity: 1,
			price: 100,
			fee: 0.01,
			executedAt: 2000,
			positionAfter: 1,
			realizedPnl: null,
		},
		completion: { author, outcome: "ORDER_CONFIRMED", completedAt: 2000 },
	};
	return {
		cycle_id: cycleId,
		evidence_json: JSON.stringify(evidence),
		pruned: 0,
	};
}

function files(rows, candles) {
	const dir = mkdtempSync(join(tmpdir(), "paper-audit-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	function write(name, data) {
		const path = join(dir, name);
		writeFileSync(path, JSON.stringify(data));
		return path;
	}
	const args = ["--evidence", write("rows.json", rows)];
	if (candles !== undefined)
		args.push("--candles", write("candles.json", candles));
	return args;
}
function report(...args) {
	const result = run(...args);
	assert.equal(result.status, 0, result.stderr);
	return JSON.parse(result.stdout);
}

test("C5 SQLite → P0 : couverture complète, relivraison OHLC neutre et coupe UTC", () => {
	const args = files(
		[row("c1")],
		[candle, candle, { ...candle, productId: "ETH-USD" }],
	);
	const { coverage, checks, segments, diagnostics } = report(
		...args,
		"--as-of",
		"1970-01-01T00:00:02Z",
	);
	assert.equal(coverage.confirmed, 1);
	assert.equal(coverage.attributed, 1);
	assert.equal(coverage.attributedNotional, 100);
	assert.equal(checks[0].status, "MATCH");
	assert.equal(checks[0].clientOrderId, "order-c1");
	assert.equal(segments[0].version, author.version);
	assert.equal(segments[0].status, "PARTIAL");
	assert.deepEqual(diagnostics, [{ cycleId: "c1", code: "TRUNCATED" }]);
	const early = report(...args, "--as-of", "1999");
	assert.equal(early.coverage.confirmed, 0);
	assert.ok(early.diagnostics.some((d) => d.code === "INCOMPLETE_CYCLE"));
});

test("C5 SQLite : absence de version malgré SHA, conflit, purge, ancien cycle et OHLC absent", () => {
	const { coverage, diagnostics, checks } = report(
		...files([
			{ ...row("missing", { version: null, sha: "f".repeat(40) }), pruned: 1 },
			row("conflict", {
				version: "7e00b0ec-e9d6-407d-aa2e-6aafe2c55350",
				sha: null,
			}),
			{ cycle_id: "old", evidence_json: null, pruned: 0 },
		]),
	);
	assert.equal(coverage.confirmed, 2);
	assert.equal(coverage.attributed, 0);
	assert.equal(checks.length, 2);
	assert.ok(checks.every((c) => c.reason === "MISSING_EXECUTION_CANDLE"));
	for (const [cycleId, code] of [
		["old", "LEGACY_CYCLE"],
		["missing", "PRUNED"],
		["missing", "UNKNOWN_VERSION"],
		["conflict", "VERSION_CONFLICT"],
	]) {
		assert.ok(
			diagnostics.some((d) => d.cycleId === cycleId && d.code === code),
			code,
		);
	}
});

test("C5 SQLite : des observations concurrentes ne sont pas une relivraison", () => {
	const { checks } = report(
		...files([row("c1")], [candle, { ...candle, observationId: "obs-2" }]),
	);
	assert.equal(checks[0].reason, "INVALID_EXECUTION_CANDLE");
});

const invalid = JSON.parse(row("c2").evidence_json);
invalid.fill.quantity = "1";
test.each([
	["purge", { pruned: 2 }],
	["JSON", { evidence_json: "{" }],
	["quantité", { evidence_json: JSON.stringify(invalid) }],
])("C5 SQLite : %s invalide, sans rapport partiel", (_, fields) => {
	assertInvalid(run(...files([row("c1"), { ...row("c2"), ...fields }])));
});
test("C5 SQLite : observation sans identifiant", () => {
	assertInvalid(run(...files([row("c1")], [{ ...candle, observationId: "" }])));
});
test.each([
	["--as-of", "tomorrow"],
	["--archive", "unused"],
])("C5 SQLite : combinaison invalide avec %s", (option, value) => {
	assertInvalid(run(...files([row("c1")]), option, value));
});

test("PR5 SQLite : limite différée, expiration et annulation de contrôle avant échéance", () => {
	function deferred(id, reason) {
		const r = row(id);
		const e = JSON.parse(r.evidence_json);
		e.origin.convention = "NEXT_PRIMARY_CLOSE";
		e.acceptance = {
			author,
			decisionId: `decision-${id}`,
			clientOrderId: e.fill.clientOrderId,
			acceptedAt: 1100,
		};
		delete e.fill;
		if (!reason) {
			e.state = "pending";
			delete e.completion;
		} else {
			const expired = reason === "LIMIT_NOT_CROSSED";
			e.settlement = {
				author,
				reason,
				candle: expired ? { ...candle, low: 101 } : null,
				effectiveAt: expired ? 2000 : 1400,
				revision: 0,
			};
			e.completion = {
				author,
				outcome: expired ? "ORDER_EXPIRED" : "CANCELLED",
				completedAt: expired ? 2100 : 1401,
			};
		}
		return { ...r, evidence_json: JSON.stringify(e) };
	}
	const args = files([
		deferred("cancel", "STOP_REQUESTED"),
		deferred("expired", "LIMIT_NOT_CROSSED"),
		deferred("pending"),
	]);
	const before = report(...args, "--as-of", "1500");
	assert.deepEqual(
		before.checks.map((c) => c.status),
		["OUT_OF_SCOPE", "PENDING", "PENDING"],
	);
	assert.equal(before.checks[0].reason, "STOP_REQUESTED");
	const after = report(...args, "--as-of", "2100");
	assert.equal(after.coverage.confirmed, 0);
	assert.deepEqual(
		after.checks.map((c) => [c.observed, c.status, c.observedReason]),
		[
			["CANCEL", "OUT_OF_SCOPE", "STOP_REQUESTED"],
			["EXPIRE", "MATCH", "LIMIT_NOT_CROSSED"],
			[null, "INCOMPLETE", null],
		],
	);
});
