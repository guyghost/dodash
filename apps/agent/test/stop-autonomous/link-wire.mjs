import { createHash } from "node:crypto";
import { types } from "node:util";
import { STOP_DAY, verifyAutonomousNetworkDeparture } from "@dodash/models";

const profile = "LINK_LOCAL_V1";
const commandLimit = 8 * 1024,
	replyLimit = 352 * 1024,
	marketLimit = 256 * 1024;
const codes = new Set([
	"STOP",
	"RATE_LIMIT",
	"WATCH_LOST",
	"BUDGET",
	"UNCERTAIN",
	"INCOMPLETE",
	"INVALID_CONFIG",
	"INVALID_TIME",
	"INVALID_SOURCE",
	"INVALID_JOURNAL",
	"MISMATCH",
	"EXPIRED",
]);
export const normalizeLinkCode = (code) =>
	codes.has(code) ? code : "UNCERTAIN";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hash = (value) =>
	typeof value === "string" &&
	/^[a-f0-9]{64}$/.test(value) &&
	value !== "0".repeat(64);
function check(ok) {
	if (!ok) throw Error("MISMATCH");
}

// Read own data properties only. Reconstruct in schema order instead of
// serializing arbitrary input (including accessors or caller-supplied toJSON).
function field(value, key) {
	check(value !== null && typeof value === "object" && !types.isProxy(value));
	const d = Object.getOwnPropertyDescriptor(value, key);
	check(d?.enumerable && Object.hasOwn(d, "value") && !Object.is(d.value, -0));
	return d.value;
}
function record(value, keys) {
	check(
		value !== null &&
			typeof value === "object" &&
			!types.isProxy(value) &&
			Object.getPrototypeOf(value) === Object.prototype &&
			Reflect.ownKeys(value).length === keys.length,
	);
	return Object.fromEntries(keys.map((k) => [k, field(value, k)]));
}
function binding(identity) {
	const id = record(identity, ["session", "generation", "routeHash"]);
	check(
		hash(id.session) &&
			hash(id.routeHash) &&
			Number.isSafeInteger(id.generation) &&
			id.generation > 0,
	);
	return { profile, ...id };
}
function attempt(input) {
	const a = record(input, [
		"family",
		"productId",
		"slotAt",
		"generation",
		"revision",
		"parentHash",
		"reservedAt",
	]);
	// Check the existing DAY shape at its reservation boundary. This does not
	// assert any departure or substitute for the independent clock-skew guard.
	check(
		verifyAutonomousNetworkDeparture(a, a.reservedAt, a.reservedAt, 0) ===
			"VALID",
	);
	return a;
}
function vector(input) {
	check(
		!types.isProxy(input) &&
			Array.isArray(input) &&
			Object.getPrototypeOf(input) === Array.prototype &&
			input.length >= 1 &&
			input.length <= 8 &&
			Reflect.ownKeys(input).length === input.length + 1,
	);
	const group = Array.from({ length: input.length }, (_, i) =>
		attempt(field(input, i)),
	);
	const first = group[0];
	const keys = new Set();
	for (const a of group) {
		check(
			a.slotAt === first.slotAt &&
				a.generation === first.generation &&
				a.parentHash === first.parentHash &&
				a.reservedAt === first.reservedAt,
		);
		const key = `${a.family}:${a.productId}`;
		check(!keys.has(key));
		keys.add(key);
	}
	const candles = group.filter((a) => a.family === "CANDLE");
	check(
		!candles.length ||
			(candles.length === STOP_DAY.products.length &&
				candles.every((a, i) => a.productId === STOP_DAY.products[i])),
	);
	return group;
}
export const linkGroupHash = (group) => sha(JSON.stringify(vector(group)));
export const linkKeyHash = (input) => sha(JSON.stringify(attempt(input)));
function coded(value) {
	const body = record(value, ["type", "code"]);
	check(codes.has(body.code));
	return body;
}
function commandBody(id, value) {
	switch (field(value, "type")) {
		case "RESERVE": {
			const body = record(value, ["type", "group"]);
			body.group = vector(body.group);
			check(body.group[0].generation === id.generation);
			return body;
		}
		case "READ": {
			const body = record(value, [
				"type",
				"groupHash",
				"attempt",
				"dispatchedAt",
			]);
			const a = attempt(body.attempt);
			check(
				hash(body.groupHash) &&
					a.generation === id.generation &&
					verifyAutonomousNetworkDeparture(
						a,
						a.reservedAt,
						body.dispatchedAt,
						0,
					) === "VALID",
			);
			body.attempt = a;
			return body;
		}
		case "STOP":
			return coded(value);
		default:
			throw Error("MISMATCH");
	}
}
function snapshot(bytes, limit) {
	check(
		!types.isProxy(bytes) &&
			Buffer.isBuffer(bytes) &&
			types.isUint8Array(bytes) &&
			Object.getPrototypeOf(bytes) === Buffer.prototype &&
			!["length", "byteLength", "byteOffset", "buffer"].some((k) =>
				Object.hasOwn(bytes, k),
			) &&
			bytes.length > 0 &&
			bytes.length <= limit &&
			!types.isSharedArrayBuffer(bytes.buffer),
	);
	return Buffer.copyBytesFrom(bytes);
}
function encode(value, limit) {
	const bytes = Buffer.from(JSON.stringify(value));
	check(bytes.length <= limit);
	return bytes;
}
function parse(bytes) {
	try {
		return JSON.parse(
			new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
		);
	} catch {
		throw Error("MISMATCH");
	}
}
export function encodeCommand(identity, body) {
	const id = binding(identity);
	return encode({ ...id, body: commandBody(id, body) }, commandLimit);
}
// Byte equality also refuses duplicate keys, alternate escapes or numbers,
// extra envelope members, whitespace and substitutions of the pinned binding.
function command(id, bytes) {
	const body = commandBody(id, field(parse(bytes), "body"));
	check(bytes.equals(encode({ ...id, body }, commandLimit)));
	return body;
}
export function decodeCommand(identity, bytes) {
	return command(binding(identity), snapshot(bytes, commandLimit));
}
function receipt(input, body) {
	switch (field(input, "type")) {
		case "ERROR":
			return coded(input);
		case "STOPPED":
			check(body.type === "STOP");
			return coded(input);
		case "RESERVED": {
			const result = record(input, ["type", "groupHash"]);
			check(
				body.type === "RESERVE" &&
					result.groupHash === linkGroupHash(body.group),
			);
			return result;
		}
		case "RECEIVED": {
			const result = record(input, ["type", "keyHash", "sentAt", "bytes"]);
			check(
				body.type === "READ" &&
					result.keyHash === linkKeyHash(body.attempt) &&
					verifyAutonomousNetworkDeparture(
						body.attempt,
						body.dispatchedAt,
						result.sentAt,
						0,
					) === "VALID",
			);
			result.bytes = snapshot(result.bytes, marketLimit).toString("base64");
			return result;
		}
		default:
			throw Error("MISMATCH");
	}
}
function envelope(id, request, result) {
	const body = command(id, request);
	return encode(
		{ ...id, commandHash: sha(request), result: receipt(result, body) },
		replyLimit,
	);
}
export function encodeReply(identity, commandBytes, result) {
	return envelope(
		binding(identity),
		snapshot(commandBytes, commandLimit),
		result,
	);
}
export function decodeReply(identity, commandBytes, replyBytes) {
	const bytes = snapshot(replyBytes, replyLimit);
	const result = field(parse(bytes), "result");
	if (field(result, "type") === "RECEIVED") {
		const text = field(result, "bytes");
		check(
			typeof text === "string" && text.length <= 4 * Math.ceil(marketLimit / 3),
		);
		result.bytes = Buffer.from(text, "base64");
	}
	// Re-encoding validates both the decoded byte limit and canonical padding.
	check(bytes.equals(encodeReply(identity, commandBytes, result)));
	return result;
}
