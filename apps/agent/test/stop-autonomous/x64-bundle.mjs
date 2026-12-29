import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { earlyNativeBundle } from "./early-bundle.mjs";

const { build } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("esbuild");
const entries = new Map([
	["x64", "x64.mjs"],
	["x64-control", "x64-control.mjs"],
	["x64-rest", "dormant.mjs"],
	["x64-control-rest", "x64-control-rest.mjs"],
]);
export function validateX64Code(mode, code) {
	assert.ok(entries.has(mode), "INVALID_PROFILE");
	const owner = mode === "x64",
		control = mode === "x64-control";
	// Shared reducers mention ARM and validate synthetic URLs, but no operational
	// issuer, service entrypoint or transport is reachable in this assembly.
	assert.ok(
		!/earlyDispatcher|earlyPilot|createEarlyAdmission|P2\.1z10-v1-pilot|earlyDossier|generateKey|\.sign\(|\b(?:TRUST|MAILBOX|SUPERVISOR|COMPUTE|WebSocket)\b|http:\/\/local|\bprocess\.env|seedClosed|node:(?:fs|net|http|child_process)|(?<!journal)\.arm\(|\barm\(bytes/.test(
			code,
		),
		"UNSAFE_PROFILE",
	);
	const rest = code
		.replace(
			/(__name\(\(\) => new Response\(null, \{ status: 403 \}\), )"fetch"\)/,
			'$1"denial")',
		)
		.replace(/\bfetch\(\)\s*\{/g, "{")
		.replace(/\bfetch:\s*(?:\/\* @__PURE__ \*\/ )?(?=\(|__name\()/g, "");
	assert.ok(
		!/\bfetch\b/.test(
			owner
				? rest
						.replace(/port\.fetch\(/g, "(")
						.replace(/async fetch\(url, init\) \{/g, "{")
				: rest,
		),
		"UNSAFE_TRANSPORT",
	);
	assert.match(code, /status: 403/);
	assert.doesNotMatch(code, /P2\.1z10-v1-(?:qualification|control)/);
	assert.deepEqual(
		code.match(/P2\.1z10\w*-x64-[\w-]+/g) ?? [],
		owner
			? ["P2.1z10g-x64-qualification"]
			: control
				? ["P2.1z10g-x64-control"]
				: [],
	);
	if (owner || control) {
		assert.match(code, /INVALID_IDENTITY/);
		assert.match(code, /validOpening\(/);
		assert.match(code, /validClosure\(/);
		assert.match(code, /blockConcurrencyWhile\(/);
		assert.match(code, /event: "X64_REFUSAL"/);
		for (const type of [
			"PREPARE",
			"CHALLENGE",
			"CONFIRM",
			"ACK",
			"STOP_READY",
			"STOPPED",
			"closing",
		])
			assert.ok(code.includes(`"${type}"`), type);
	} else assert.doesNotMatch(code, /X64_REFUSAL|blockConcurrencyWhile/);
	if (owner) {
		for (const term of [
			"SIM-EARLY-20261230-v1",
			"X64_PORT",
			"http://engine/early/v1",
			"STOP_READY",
			'instance: "standard-4"',
			"enableInternet: false",
			'event: "X64_PORT"',
		])
			assert.ok(code.includes(term), term);
		assert.equal(code.match(/port\.fetch\(/g)?.length, 3);
		assert.equal(code.match(/container\.start\(/g)?.length, 2);
		assert.equal(code.match(/enableInternet/g)?.length, 1);
		assert.ok(
			!/standard-2|https?:\/\/(?!(?:engine\/early\/v1|api\.hyperliquid\.xyz\/info)["']|stately\.ai\/docs\/persistence\b)/.test(
				code,
			),
			"INVALID_ENGINE",
		);
	} else
		assert.doesNotMatch(
			code,
			/https?:\/\/|node:|getTcpPort|enableInternet|\bcontainer\.start|SIMULATE/,
		);
	if (control) {
		assert.match(code, /event\.noRetry\(\)/);
		assert.equal(code.match(/scheduled\(/g)?.length, 1);
	} else assert.ok(!/\bscheduled\s*\(/.test(code), "UNEXPECTED_CRON");
	if (!owner && !control)
		assert.doesNotMatch(
			code,
			/\.start\(|setAlarm|\balarm\(|qualify|\.stop\(|\.pulse\(|\.observe\(|EarlyService|ControlService/,
		);
}
export async function x64Bundle(mode) {
	const entry = entries.get(mode);
	if (!entry) throw Error("INVALID_PROFILE");
	let code;
	if (mode === "x64") code = await earlyNativeBundle();
	else {
		const { metafile, outputFiles } = await build({
			absWorkingDir: import.meta.dirname,
			entryPoints: [entry],
			format: "esm",
			target: "es2022",
			bundle: true,
			metafile: true,
			write: false,
			legalComments: "none",
			external: ["cloudflare:workers"],
		});
		assert.equal(outputFiles.length, 1);
		const [out] = Object.values(metafile.outputs);
		const active = mode === "x64-control";
		assert.deepEqual(
			Object.keys(out.inputs).sort(),
			active
				? [
						"control-limit.mjs",
						"early-alarm.mjs",
						"early-closure.mjs",
						"early-control-worker.mjs",
						"early-pulse.mjs",
						entry,
						"x64-witness.mjs",
					]
				: [entry],
		);
		assert.deepEqual(out.exports.sort(), [
			...(active ? ["ControlService"] : []),
			mode === "x64-rest" ? "AutonomousOwner" : "EarlyControl",
			"default",
		]);
		assert.deepEqual(
			out.imports.map((i) => i.path),
			["cloudflare:workers"],
		);
		code = outputFiles[0].text;
	}
	validateX64Code(mode, code);
	return code;
}
