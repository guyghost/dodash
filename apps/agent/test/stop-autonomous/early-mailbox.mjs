// Dedicated private binding only. R2 bytes never select a trust anchor or an
// operation. The supervisor must pin seals in SQLite before forwarding bytes;
// neither a storage receipt nor a successful read authenticates a command.
import { boundedRelease, withinRelease } from "./control-limit.mjs";

const uuid = (v) =>
	typeof v === "string" &&
	/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
		v,
	);
const hash = (v) =>
	typeof v === "string" && /^[a-f0-9]{64}$/.test(v) && v !== "0".repeat(64);
const encoder = new TextEncoder();
const conflict = Symbol(),
	stop = Symbol();
function check(ok) {
	if (!ok) throw conflict;
}
async function bounded(run) {
	try {
		return await boundedRelease(2000, async (signal) => {
			const active = () => {
				if (!withinRelease(signal)) throw Error("EXPIRED");
			};
			const result = await run(active);
			active();
			return result;
		});
	} catch (e) {
		throw Error(
			e === conflict ? "CONFLICT" : e === stop ? "STOP" : "UNAVAILABLE",
		);
	}
}
function identity(object, key, max) {
	check(
		object?.key === key &&
			Number.isSafeInteger(object.size) &&
			object.size > 0 &&
			object.size <= max &&
			// R2 may report the full range even for a non-ranged GET.
			(object.range === undefined ||
				(object.range?.offset === 0 && object.range.length === object.size)),
	);
	for (const field of [object.version, object.etag])
		check(typeof field === "string" && field.length > 0 && field.length <= 128);
	return JSON.stringify([key, object.version, object.etag, object.size]);
}
async function seal(id, bytes) {
	const prefix = encoder.encode(id);
	const data = new Uint8Array(prefix.length + bytes.length);
	data.set(prefix);
	data.set(bytes, prefix.length);
	return Array.from(
		new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
		(b) => b.toString(16).padStart(2, "0"),
	).join("");
}

const limits = { QUALIFIED: 32 * 1024, ARM: 256 * 1024, CHALLENGE: 64 };
export function earlyMailboxKey(workerVersion, controlVersion, kind) {
	if (
		!uuid(workerVersion) ||
		!uuid(controlVersion) ||
		workerVersion === controlVersion ||
		typeof kind !== "string" ||
		!(kind === "STOP" || Object.hasOwn(limits, kind))
	)
		throw Error("CONFLICT");
	return `P2.1z10a-v1/${workerVersion}/${controlVersion}/${kind}`;
}
export function createEarlyMailbox({
	bucket,
	workerVersion,
	controlVersion,
} = {}) {
	const keyFor = (kind) => earlyMailboxKey(workerVersion, controlVersion, kind);
	const stopKey = keyFor("STOP");
	const taken = new Set();
	// Presence alone denies. Never read or interpret STOP contents.
	async function stopped() {
		const hit = await bucket.head(stopKey);
		if (hit === null) return false;
		check(hit?.key === stopKey);
		return true;
	}
	async function guard(active) {
		active();
		if (await stopped()) throw stop;
		active();
	}
	async function read(kind, active) {
		const key = keyFor(kind),
			max = limits[kind];
		const object = await bucket.get(key);
		if (object === null) return null;
		const reader = object.body.getReader();
		let id, bytes;
		try {
			id = identity(object, key, max);
			bytes = new Uint8Array(object.size);
			let offset = 0;
			while (true) {
				active();
				const { done, value } = await reader.read();
				if (done) break;
				check(
					value instanceof Uint8Array &&
						value.length &&
						offset + value.length <= bytes.length,
				);
				bytes.set(value, offset);
				offset += value.length;
			}
			check(offset === bytes.length);
		} finally {
			await reader.cancel();
		}
		const digest = await seal(id, bytes);
		active();
		check(identity(await bucket.head(key), key, max) === id);
		return { bytes, seal: digest };
	}
	async function take(kind) {
		return bounded(async (active) => {
			check(kind === "ARM" || kind === "QUALIFIED");
			await guard(active);
			check(!taken.has(kind));
			taken.add(kind);
			const result = await read(kind, active);
			await guard(active);
			if (!result) taken.delete(kind);
			return result;
		});
	}
	async function verify(kind, expected) {
		return bounded(async (active) => {
			check(
				typeof kind === "string" &&
					Object.hasOwn(limits, kind) &&
					hash(expected),
			);
			await guard(active);
			check((await read(kind, active))?.seal === expected);
			await guard(active);
			return true;
		});
	}
	// The only write path is the fixed-size challenge issued by the owner.
	async function publish(challenge) {
		return bounded(async (active) => {
			check(hash(challenge));
			await guard(active);
			const key = keyFor("CHALLENGE");
			const bytes = encoder.encode(challenge);
			const saved = await bucket.put(key, bytes, {
				onlyIf: { etagDoesNotMatch: "*" },
			});
			const expected = await seal(identity(saved, key, 64), bytes);
			active();
			check((await read("CHALLENGE", active))?.seal === expected);
			await guard(active);
			return expected;
		});
	}
	return Object.freeze({
		take,
		check: verify,
		publish,
		stopped: () => bounded(stopped),
	});
}
