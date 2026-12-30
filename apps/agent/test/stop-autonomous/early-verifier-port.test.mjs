import { earlyVerifierReplayHash, earlyVerifierRoles } from "@dodash/models";
import { expect, it } from "vitest";
import { earlyVerifierSample } from "../../../../models/paper-stop-autonomous-verifier.fixture.ts";
import { canonical, encoder, replayHash } from "./early-admission-codec.mjs";
import { createVerifierService } from "./early-verifier-port.mjs";

const wire = (value) => encoder.encode(canonical(value));
const result = (role, status = "BLOCKED") => ({
	role,
	status,
	authorization: "NOT_AUTHORIZED",
});
class Base {}
function service(role) {
	const Service = createVerifierService(Base, role);
	return new Service();
}

it("L2_RPC: private replay projection matches the admission codec pin", () => {
	expect(earlyVerifierReplayHash).toBe(replayHash);
});

it("L2_RPC: closed service surface, empty HTTP 403 and no human roles", async () => {
	expect(new Set(earlyVerifierRoles).size).toBe(9);
	for (const role of [
		"AUDITOR",
		"STOP",
		"APPROVAL",
		"command",
		undefined,
		null,
		{},
	])
		expect(() => service(role)).toThrow("BLOCKED");
	const port = service("COMMAND");
	expect(port).toBeInstanceOf(Base);
	expect(Reflect.ownKeys(Object.getPrototypeOf(port)).sort()).toEqual([
		"constructor",
		"fetch",
		"inspect",
	]);
	const response = await port.fetch();
	expect(response.status).toBe(403);
	expect(response.body).toBeNull();
});

it.each(earlyVerifierRoles)(
	"L2_RPC: %s checks only its own projection without granting or retaining authority",
	(role) => {
		const port = service(role);
		const sample = earlyVerifierSample(role);
		const valid = wire(sample);
		expect(port.inspect(valid)).toStrictEqual(result(role, "CONSISTENT"));
		for (const other of earlyVerifierRoles) {
			if (other === role) continue;
			const foreign = earlyVerifierSample(other);
			expect(port.inspect(wire(foreign))).toStrictEqual(result(role));
			expect(port.inspect(wire({ ...foreign, role }))).toStrictEqual(
				result(role),
			);
		}
		sample.projection.run = "private-invalid-run";
		expect(port.inspect(wire(sample))).toStrictEqual(result(role));
		expect(port.inspect(valid)).toStrictEqual(result(role, "CONSISTENT"));
	},
);

it("L2_RPC: accepts a bounded view, not a string, plain array, buffer, other view or extra argument", () => {
	const port = service("REMOTE");
	const sample = earlyVerifierSample("REMOTE");
	const bytes = wire(sample);
	const framed = new Uint8Array([0, ...bytes, 0]);
	expect(port.inspect(framed.subarray(1, -1))).toStrictEqual(
		result("REMOTE", "CONSISTENT"),
	);
	expect(port.inspect()).toStrictEqual(result("REMOTE"));
	expect(port.inspect(bytes, undefined)).toStrictEqual(result("REMOTE"));
	for (const input of [
		null,
		canonical(sample),
		sample,
		Array.from(bytes),
		bytes.buffer,
		new DataView(bytes.buffer),
		new Int8Array(bytes.buffer),
		new Uint8Array(),
		new Proxy(bytes, {}),
	])
		expect(port.inspect(input)).toStrictEqual(result("REMOTE"));
});

it("L2_RPC: refuses duplicate members, noncanonical JSON, UTF-8 errors and BOM", () => {
	const port = service("REMOTE");
	const sample = earlyVerifierSample("REMOTE");
	const text = canonical(sample);
	for (const raw of [
		JSON.stringify(sample),
		` ${text}`,
		`${text}\n`,
		text.slice(0, -1),
		text.replace("REMOTE", "\\u0052EMOTE"),
		text.replace(String(sample.asOf), `${sample.asOf}.0`),
		text.replace("{", '{"role":"STOP",'),
		text.replace('"projection":{', '"projection":{"run":"hidden",'),
		`\ufeff${text}`,
	]) {
		expect(port.inspect(encoder.encode(raw))).toStrictEqual(result("REMOTE"));
	}
	expect(
		port.inspect(new Uint8Array([0xc0, 0x80, ...wire(sample)])),
	).toStrictEqual(result("REMOTE"));
});

it("L2_RPC: closed envelope, timestamp and model failures return no supplied data", () => {
	const port = service("WATCH");
	const sample = earlyVerifierSample("WATCH");
	for (const input of [
		null,
		[],
		{},
		{ ...sample, domain: "P2.1z10-v1" },
		{ ...sample, role: "STOP" },
		{ ...sample, extra: "private" },
		{ ...sample, projection: undefined },
		{ ...sample, projection: { ...sample.projection, signature: "private" } },
		{ ...sample, projection: { ...sample.projection, independent: false } },
		...[
			null,
			undefined,
			String(sample.asOf),
			sample.asOf + 0.5,
			2 ** 53,
			sample.projection.issuedAt - 1,
		].map((asOf) => ({ ...sample, asOf })),
	])
		expect(port.inspect(wire(input))).toStrictEqual(result("WATCH"));
});

it("L2_RPC: oversized, deeply nested and wide JSON fail closed", () => {
	const port = service("COMMAND");
	for (const raw of [
		" ".repeat(65537),
		"[".repeat(20000) + "]".repeat(20000),
		canonical(Array(129).fill(0)),
		canonical(
			Object.fromEntries(Array.from({ length: 65 }, (_, i) => [i, true])),
		),
	])
		expect(port.inspect(encoder.encode(raw))).toStrictEqual(result("COMMAND"));
});
