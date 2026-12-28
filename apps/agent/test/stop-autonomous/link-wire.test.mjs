import { createHash } from "node:crypto";
import { STOP_DAY } from "@dodash/models";
import { describe, expect, it, vi } from "vitest";
import {
	decodeCommand,
	decodeReply,
	encodeCommand,
	encodeReply,
	linkGroupHash,
	linkKeyHash,
	normalizeLinkCode,
} from "./link-wire.mjs";

const identity = {
	session: "a".repeat(64),
	generation: 3,
	routeHash: "b".repeat(64),
};
const slotAt = STOP_DAY.firstDueAt + STOP_DAY.intervalMs;
const group = ["CANDLE", "L2"].flatMap((family) =>
	STOP_DAY.products.map((productId) => ({
		family,
		productId,
		slotAt,
		generation: 3,
		revision: family === "CANDLE" ? 2 : 1,
		parentHash: "c".repeat(64),
		reservedAt: slotAt + 1,
	})),
);
const attempt = group[4],
	groupHash = linkGroupHash(group),
	keyHash = linkKeyHash(attempt);
const reserve = { type: "RESERVE", group };
const read = { type: "READ", groupHash, attempt, dispatchedAt: slotAt + 2 };
const stop = { type: "STOP", code: "STOP" };
const reserved = { type: "RESERVED", groupHash };
const received = {
	type: "RECEIVED",
	keyHash,
	sentAt: slotAt + 500,
	bytes: Buffer.from([0xff]),
};
const stopped = { type: "STOPPED", code: "RATE_LIMIT" };
const error = { type: "ERROR", code: "UNCERTAIN" };
const reverse = (o) => Object.fromEntries(Object.entries(o).reverse());
const wire = (o) => Buffer.from(JSON.stringify(o));
const request = encodeCommand(identity, read),
	response = encodeReply(identity, request, received);
const refuse = (fn) => expect(fn).toThrow(/^MISMATCH$/);

describe("P2.1z6 V2 canonical private commands and replies", () => {
	it.each([
		[reserve, reserved],
		[read, received],
		[stop, stopped],
		[read, error],
		[reserve, error],
		[stop, error],
	])("round trip %# binds the exact command bytes", (body, result) => {
		const command = encodeCommand(identity, body);
		expect(
			command.equals(wire({ profile: "LINK_LOCAL_V1", ...identity, body })),
		).toBe(true);
		expect(decodeCommand(identity, command)).toStrictEqual(body);
		const bytes = encodeReply(identity, command, result);
		expect(JSON.parse(bytes).commandHash).toBe(
			createHash("sha256").update(command).digest("hex"),
		);
		expect(decodeReply(identity, command, bytes)).toStrictEqual(result);
	});
	it("canonicalizes record key order recursively but preserves array order", () => {
		const reordered = group.map(reverse);
		expect(linkGroupHash(reordered)).toBe(groupHash);
		expect(linkKeyHash(reverse(attempt))).toBe(keyHash);
		expect(
			encodeCommand(reverse(identity), { group: reordered, type: "RESERVE" }),
		).toEqual(encodeCommand(identity, reserve));
		expect(
			encodeCommand(identity, reverse({ ...read, attempt: reverse(attempt) })),
		).toEqual(request);
		expect(encodeReply(identity, request, reverse(received))).toEqual(response);
		const alternate = [...group.slice(4), ...group.slice(0, 4)];
		expect(linkGroupHash(alternate)).not.toBe(groupHash);
		refuse(() =>
			encodeReply(
				identity,
				encodeCommand(identity, { ...reserve, group: alternate }),
				reserved,
			),
		);
	});
	it("transfers exactly 256 KiB without sharing a backing view or accepting oversized decoded bytes", () => {
		const bytes = Buffer.alloc(256 * 1024, 0xab),
			reply = encodeReply(identity, request, { ...received, bytes });
		expect(reply.length).toBeLessThanOrEqual(352 * 1024);
		bytes.fill(0);
		const first = decodeReply(identity, request, reply);
		expect(Buffer.isBuffer(first.bytes)).toBe(true);
		expect(first.bytes.equals(Buffer.alloc(256 * 1024, 0xab))).toBe(true);
		first.bytes.fill(0);
		expect(decodeReply(identity, request, reply).bytes[0]).toBe(0xab);
		const oversized = Buffer.alloc(256 * 1024 + 1);
		refuse(() =>
			encodeReply(identity, request, { ...received, bytes: oversized }),
		);
		const forged = JSON.parse(reply);
		forged.result.bytes = oversized.toString("base64");
		expect(wire(forged).length).toBeLessThan(352 * 1024);
		refuse(() => decodeReply(identity, request, wire(forged)));
	});
	it.each(["/w", "/w=", "/w===", "/x==", "_w==", "/w== ", "", "/w==\n"])(
		"rejects alternate or empty base64 %j",
		(text) => {
			const forged = JSON.parse(response);
			forged.result.bytes = text;
			refuse(() => decodeReply(identity, request, wire(forged)));
		},
	);
	it("rejects shared memory and refuses to trust a shadowed buffer length", () => {
		const hidden = Buffer.alloc(256 * 1024 + 1);
		Object.defineProperty(hidden, "length", { value: 1 });
		for (const bytes of [hidden, Buffer.from(new SharedArrayBuffer(1))])
			refuse(() => encodeReply(identity, request, { ...received, bytes }));
	});
	it.each(["request", "reply"])(
		"refuses noncanonical, truncated or oversized %s before accepting JSON",
		(kind) => {
			const command = kind === "request",
				original = command ? request : response,
				limit = (command ? 8 : 352) * 1024;
			const decode = (bytes) =>
				command
					? decodeCommand(identity, bytes)
					: decodeReply(identity, request, bytes);
			const text = original.toString();
			const variants = [
				original.subarray(0, -1),
				Buffer.concat([Buffer.from([239, 187, 191]), original]),
				Buffer.from(`${text} `),
				Buffer.from(text.replace("LINK", "\\u004cINK")),
				Buffer.from(text.replace('"generation":3', '"generation":3.0')),
				Buffer.from(
					text.replace('"generation":3', '"generation":1,"generation":3'),
				),
				wire(reverse(JSON.parse(text))),
				wire({ ...JSON.parse(text), proof: true }),
				Buffer.alloc(limit + 1),
				Buffer.from([255]),
				new Uint8Array(original),
				text,
			];
			for (const value of variants) refuse(() => decode(value));
		},
	);
	it.each([
		{ session: "d".repeat(64) },
		{ routeHash: "d".repeat(64) },
		{ generation: 4 },
	])("cannot substitute the binding %j", (delta) => {
		const other = { ...identity, ...delta };
		refuse(() => decodeCommand(other, request));
		refuse(() => encodeReply(other, request, received));
		refuse(() => decodeReply(other, request, response));
		for (const bytes of [request, response]) {
			const forged = wire({ ...JSON.parse(bytes), ...delta });
			if (bytes === request) refuse(() => decodeCommand(identity, forged));
			else refuse(() => decodeReply(identity, request, forged));
		}
	});
	it("rejects crossed receipts even for another handoff of the same key and for error responses", () => {
		for (const other of [
			{ ...read, dispatchedAt: slotAt + 3 },
			{ ...read, groupHash: "e".repeat(64) },
			{ ...read, attempt: group[5] },
			stop,
			reserve,
		]) {
			const bytes = encodeCommand(identity, other);
			refuse(() => decodeReply(identity, bytes, response));
			refuse(() =>
				decodeReply(identity, bytes, encodeReply(identity, request, error)),
			);
		}
		for (const bad of [
			{ ...received, keyHash: linkKeyHash(group[5]) },
			{ ...received, sentAt: slotAt + 1 },
			{ ...received, sentAt: slotAt + 501 },
			{ ...received, bytes: new Uint8Array([0]) },
			stopped,
			reserved,
			{ ...error, reason: "x" },
			{ ...error, code: "free text" },
			{ ...received, url: "x" },
		])
			refuse(() => encodeReply(identity, request, bad));
		const forged = JSON.parse(response);
		forged.result.keyHash = linkKeyHash(group[5]);
		refuse(() => decodeReply(identity, request, wire(forged)));
	});
	it("pins the qualification profile; signatures, headers, route overrides and nested free data are never commands", () => {
		for (const delta of [
			{ session: "0".repeat(64) },
			{ session: "A".repeat(64) },
			{ generation: 0 },
			{ generation: 1.5 },
			{ routeHash: "" },
			{ profile: "LINK_LOCAL_V1" },
		])
			refuse(() => encodeCommand({ ...identity, ...delta }, stop));
		refuse(() =>
			decodeCommand(
				identity,
				wire({ ...JSON.parse(request), profile: "LIVE" }),
			),
		);
		for (const extra of [
			"url",
			"headers",
			"body",
			"raw",
			"routeHash",
			"proof",
			"signature",
			"now",
		]) {
			refuse(() => encodeCommand(identity, { ...read, [extra]: true }));
			refuse(() =>
				encodeCommand(identity, {
					...read,
					attempt: { ...attempt, [extra]: true },
				}),
			);
			refuse(() =>
				encodeCommand(identity, {
					...reserve,
					group: group.with(1, { ...group[1], [extra]: true }),
				}),
			);
		}
		for (const body of [
			{ type: "POST" },
			{ ...stop, code: "something" },
			{ ...read, groupHash: "0".repeat(64) },
			{ ...read, dispatchedAt: slotAt },
			{ ...read, dispatchedAt: slotAt + 501 },
			{ ...read, attempt: { ...attempt, generation: 2 } },
			null,
		])
			refuse(() => encodeCommand(identity, body));
	});
	it("rejects malformed or mixed groups before hashing or reserving them", () => {
		for (const bad of [
			[],
			group.slice(1),
			[...group, attempt],
			[attempt, attempt],
			Array(1),
			group.with(0, { ...group[0], generation: 2 }),
			group.with(4, { ...attempt, reservedAt: slotAt + 2 }),
			group.with(5, { ...group[5], parentHash: "a".repeat(64) }),
			group.with(6, { ...group[6], productId: "DOGE-USD" }),
			group.with(7, { ...group[7], family: "ACCOUNT" }),
		]) {
			refuse(() => linkGroupHash(bad));
			refuse(() => encodeCommand(identity, { ...reserve, group: bad }));
		}
		refuse(() => encodeCommand({ ...identity, generation: 4 }, reserve));
	});
	it("does not execute getters, proxies or toJSON hooks on local requests", () => {
		const trap = vi.fn(() => {
			throw Error("called");
		});
		for (const value of [
			Object.defineProperty({ ...read }, "type", { get: trap }),
			new Proxy(read, { get: trap, ownKeys: trap }),
			{ ...read, toJSON: trap },
			{ ...read, [Symbol("x")]: 1 },
			Object.defineProperty({ ...read }, "x", { value: 1 }),
		])
			refuse(() => encodeCommand(identity, value));
		refuse(() =>
			linkGroupHash(Object.defineProperty([...group], 1, { get: trap })),
		);
		expect(trap).not.toHaveBeenCalled();
	});
	it("normalizes only at the API boundary, never admitting unknown codes on the wire", () => {
		for (const code of [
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
		])
			expect(normalizeLinkCode(code)).toBe(code);
		for (const code of ["STOPPED", "private error", 0, {}, null, undefined])
			expect(normalizeLinkCode(code)).toBe("UNCERTAIN");
	});
});
