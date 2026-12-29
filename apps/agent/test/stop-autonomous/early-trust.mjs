// Host-only inventory comparison, never a signature or deployment grant.
// node early-trust.mjs INVENTORY_JSON [INDEPENDENT_SHA256]
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { canonical, check, sha, validHash } from "./early-admission-codec.mjs";
import { validateEarlyTrust } from "./early-authority-proof.mjs";

const limit = 8192;
const report = (status, fingerprint = null) => ({
	status,
	fingerprint,
	authorization: "NOT_AUTHORIZED",
});

async function compareInventory(bytes, reference) {
	try {
		check(
			bytes instanceof Uint8Array &&
				bytes.byteLength > 0 &&
				bytes.byteLength <= limit,
		);
		check(reference === undefined || validHash(reference));
		const text = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(new Uint8Array(bytes));
		const pins = validateEarlyTrust(JSON.parse(text));
		// All allowed names and values are whitespace-free ASCII. Retain input
		// member order here: a duplicate lost by JSON.parse cannot round-trip.
		check(JSON.stringify(pins) === text.replace(/[ \t\r\n]/g, ""));
		const fingerprint = await sha(canonical(pins));
		if (reference === undefined)
			return { result: report("MISSING_REFERENCE", fingerprint) };
		if (reference !== fingerprint)
			return { result: report("MISMATCH", fingerprint) };
		return { result: report("MATCH", fingerprint), pins };
	} catch {
		return { result: report("BLOCKED") };
	}
}

export async function verifyEarlyTrust(bytes, reference) {
	return (await compareInventory(bytes, reference)).result;
}

// Only the checked snapshot can cross into staging; no second decode or file read.
export async function readVerifiedEarlyTrust(bytes, reference) {
	if (bytes === undefined || bytes === null) throw Error("MISSING_TRUST");
	const { result, pins } = await compareInventory(bytes, reference);
	if (result.status !== "MATCH") throw Error(result.status);
	return pins;
}

async function run(args) {
	try {
		check(args.length === 1 || args.length === 2);
		const [path, reference] = args;
		const file = await lstat(path, { bigint: true });
		check(file.isFile() && file.size > 0n && file.size <= BigInt(limit));
		const input = await open(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			const before = await input.stat({ bigint: true });
			check(
				before.isFile() &&
					file.dev === before.dev &&
					file.ino === before.ino &&
					file.size === before.size &&
					file.ctimeNs === before.ctimeNs,
			);
			const bytes = new Uint8Array(Number(before.size) + 1);
			const { bytesRead } = await input.read(bytes);
			const after = await input.stat({ bigint: true });
			check(
				bytesRead === Number(before.size) &&
					before.size === after.size &&
					before.ctimeNs === after.ctimeNs,
			);
			return await verifyEarlyTrust(bytes.subarray(0, bytesRead), reference);
		} finally {
			await input.close();
		}
	} catch {
		return report("BLOCKED");
	}
}

if (import.meta.main) {
	const result = await run(process.argv.slice(2));
	console.log(JSON.stringify(result));
	process.exitCode = result.status === "MATCH" ? 0 : 1;
}
