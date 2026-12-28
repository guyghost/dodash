import { expect, it, vi } from "vitest";
import { createEarlyMailbox, earlyMailboxKey } from "./early-mailbox.mjs";

const workerVersion = crypto.randomUUID(),
	controlVersion = crypto.randomUUID();
const key = (kind) => earlyMailboxKey(workerVersion, controlVersion, kind);
const challenge = "1".repeat(64);
function mock() {
	const objects = new Map();
	function seed(kind, bytes = new Uint8Array([1, 2])) {
		const k = key(kind);
		const row = {
			key: k,
			size: bytes.length,
			etag: "opaque",
			version: crypto.randomUUID(),
			bytes,
		};
		objects.set(k, row);
		return row;
	}
	const bucket = {
		head: vi.fn(async (k) => objects.get(k) ?? null),
		get: vi.fn(async (k) => {
			const obj = objects.get(k);
			if (!obj) return null;
			const { bytes, ...meta } = obj;
			return {
				...meta,
				body: new ReadableStream({
					start(controller) {
						controller.enqueue(bytes);
						controller.close();
					},
				}),
			};
		}),
		put: vi.fn(async (k, bytes, options) => {
			if (k !== key("CHALLENGE") || options.onlyIf.etagDoesNotMatch !== "*")
				throw Error("INVALID_WRITE");
			if (objects.has(k)) return null;
			return seed("CHALLENGE", bytes);
		}),
	};
	const open = () =>
		createEarlyMailbox({ bucket, workerVersion, controlVersion });
	return { box: open(), bucket, open, seed, objects };
}

it("V5: only distinct version pairs and fixed control roles can address the private bucket", async () => {
	const { box, bucket } = mock();
	for (const kind of ["QUALIFY", "../ARM", "toString", "JOURNAL"])
		expect(() => key(kind)).toThrow("CONFLICT");
	for (const version of ["../probe", workerVersion])
		expect(() => earlyMailboxKey(workerVersion, version, "ARM")).toThrow(
			"CONFLICT",
		);
	for (const kind of ["STOP", "CHALLENGE", "QUALIFY"])
		await expect(box.take(kind)).rejects.toThrow("CONFLICT");
	await expect(box.publish({ cash: 0 })).rejects.toThrow("CONFLICT");
	expect(bucket.get).not.toHaveBeenCalled();
	expect(bucket.put).not.toHaveBeenCalled();
});

it("V5: challenge has one conditional writer, exact readback, no overwrite even with identical bytes", async () => {
	const { box, bucket, open, objects } = mock();
	const seal = await box.publish(challenge);
	expect(await open().check("CHALLENGE", seal)).toBe(true);
	expect(bucket.put).toHaveBeenCalledWith(
		key("CHALLENGE"),
		new TextEncoder().encode(challenge),
		{ onlyIf: { etagDoesNotMatch: "*" } },
	);
	await expect(open().publish(challenge)).rejects.toThrow("CONFLICT");
	objects.get(key("CHALLENGE")).bytes[0]++;
	await expect(box.check("CHALLENGE", seal)).rejects.toThrow("CONFLICT");
});

it("V5: challenge replaced before readback is never acknowledged", async () => {
	const { box, bucket, seed } = mock();
	bucket.put.mockImplementationOnce(async (_, bytes) => {
		const saved = seed("CHALLENGE", bytes);
		seed("CHALLENGE", bytes);
		return saved;
	});
	await expect(box.publish(challenge)).rejects.toThrow("CONFLICT");
});

it.each([
	["QUALIFIED", 32768],
	["ARM", 262144],
])(
	"V5: %s is bounded, returned once and rechecked against pinned SQLite seal",
	async (kind, max) => {
		const { box, open, objects, seed, bucket } = mock();
		expect(await box.take(kind)).toBeNull();
		const original = seed(kind, new Uint8Array(max));
		const { bytes, seal } = await box.take(kind);
		expect(bytes.length).toBe(max);
		bytes[0]++;
		await expect(box.take(kind)).rejects.toThrow("CONFLICT");
		expect(await open().check(kind, seal)).toBe(true);
		original.bytes[0]++;
		await expect(open().check(kind, seal)).rejects.toThrow("CONFLICT");
		seed(kind, new Uint8Array(max));
		await expect(open().check(kind, seal)).rejects.toThrow("CONFLICT");
		objects.delete(key(kind));
		await expect(open().check(kind, seal)).rejects.toThrow("CONFLICT");
		seed(kind, new Uint8Array(max + 1));
		await expect(open().take(kind)).rejects.toThrow("CONFLICT");
		expect(bucket.put).not.toHaveBeenCalled();
	},
);

it("V5: wrong role/version, partial streams, changed heads or competing deliveries cannot pass", async () => {
	const { box, open, seed, bucket } = mock();
	for (const change of [
		{ size: 0 },
		{ size: 1 },
		{ size: 3 },
		{ range: { offset: 1, length: 1 } },
		{ key: key("ARM") },
		{ version: "" },
	]) {
		Object.assign(seed("QUALIFIED"), change);
		await expect(open().take("QUALIFIED")).rejects.toThrow("CONFLICT");
	}
	const row = seed("ARM");
	bucket.head
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce({ ...row, version: "replaced" });
	await expect(open().take("ARM")).rejects.toThrow("CONFLICT");
	const both = await Promise.allSettled([box.take("ARM"), box.take("ARM")]);
	expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
	const { seal } = both.find((r) => r.status === "fulfilled").value;
	Object.assign(seed("QUALIFIED"), { ...row, key: key("QUALIFIED") });
	await expect(box.check("QUALIFIED", seal)).rejects.toThrow("CONFLICT");
});

it("V5: STOP is deny-only and preempts a command even if it arrives during the read", async () => {
	const { box, seed, bucket } = mock();
	seed("ARM");
	seed("STOP", new Uint8Array());
	bucket.head.mockResolvedValueOnce(null);
	await expect(box.take("ARM")).rejects.toThrow("STOP");
	expect(await box.stopped()).toBe(true);
	await expect(box.publish(challenge)).rejects.toThrow("STOP");
	expect(bucket.get).toHaveBeenCalledTimes(1);
	expect(bucket.put).not.toHaveBeenCalled();
});

it("V5: outages and late replies fail closed without leaking provider text or retrying", async () => {
	const { box, bucket } = mock();
	bucket.head.mockRejectedValueOnce(Error("private detail"));
	await expect(box.stopped()).rejects.toThrow("UNAVAILABLE");
	vi.useFakeTimers();
	try {
		const deferred = Promise.withResolvers();
		bucket.head.mockReturnValueOnce(deferred.promise);
		const failed = expect(box.publish(challenge)).rejects.toThrow(
			"UNAVAILABLE",
		);
		await vi.advanceTimersByTimeAsync(2000);
		await failed;
		deferred.resolve(null);
		await vi.advanceTimersByTimeAsync(1);
		expect(bucket.put).not.toHaveBeenCalled();
	} finally {
		vi.useRealTimers();
	}
});
