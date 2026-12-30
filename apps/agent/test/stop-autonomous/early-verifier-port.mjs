import { earlyVerifierRoles, inspectEarlyProjection } from "@dodash/models";

// The private wire uses the admission codec's sorted JSON, without importing
// the admission graph. Bound recursion before canonical reserialization.
function ordered(value, depth = 0) {
	if (depth > 8) throw Error("BLOCKED");
	if (!value || typeof value !== "object") return value;
	const child = (item) => ordered(item, depth + 1);
	if (Array.isArray(value)) {
		if (value.length > 128) throw Error("BLOCKED");
		return Object.freeze(value.map(child));
	}
	const keys = Object.keys(value);
	if (keys.length > 64) throw Error("BLOCKED");
	return Object.freeze(
		Object.fromEntries(keys.sort().map((key) => [key, child(value[key])])),
	);
}

function consistent(role, bytes) {
	if (
		!ArrayBuffer.isView(bytes) ||
		!(bytes instanceof Uint8Array) ||
		!bytes.byteLength ||
		bytes.byteLength > 64 * 1024
	)
		return false;
	const copy = new Uint8Array(bytes);
	// Preserve a BOM as a character so JSON.parse rejects it.
	const text = new TextDecoder("utf-8", {
		fatal: true,
		ignoreBOM: true,
	}).decode(copy);
	const message = ordered(JSON.parse(text));
	return (
		JSON.stringify(message) === text &&
		Object.keys(message).length === 4 &&
		Object.hasOwn(message, "projection") &&
		message.domain === "P2.1z10l-v1" &&
		message.role === role &&
		Number.isSafeInteger(message.asOf) &&
		inspectEarlyProjection(role, message.projection, message.asOf) ===
			"CONSISTENT"
	);
}

export function createVerifierService(WorkerEntrypoint, role) {
	if (!earlyVerifierRoles.includes(role)) throw Error("BLOCKED");
	return class VerifierService extends WorkerEntrypoint {
		fetch() {
			return new Response(null, { status: 403 });
		}
		inspect(bytes, ...extra) {
			let status = "BLOCKED";
			try {
				if (extra.length === 0 && consistent(role, bytes))
					status = "CONSISTENT";
			} catch {
				// Never return parser errors or include any projection data in the result.
			}
			return { role, status, authorization: "NOT_AUTHORIZED" };
		}
	};
}
