import { autonomousGates } from "@dodash/models";

const roles = Object.freeze([
	"COMMAND",
	"REMOTE",
	"CALENDAR",
	"PILOT",
	...autonomousGates,
]);
const encoder = new TextEncoder();
const limit = 256 * 1024;
const check = (ok) => {
	if (!ok) throw Error("BLOCKED");
};
const validHash = (v) =>
	typeof v === "string" && /^[a-f0-9]{64}$/.test(v) && v !== "0".repeat(64);
const id = (v) =>
	typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
function exact(value, keys) {
	check(
		value &&
			typeof value === "object" &&
			!Array.isArray(value) &&
			Object.keys(value).length === keys.length &&
			keys.every((k) => Object.hasOwn(value, k)),
	);
}
function canonical(value) {
	return JSON.stringify(value, (_, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(
					Object.keys(v)
						.sort()
						.map((k) => [k, v[k]]),
				)
			: v,
	);
}
function parse(text, max = limit) {
	check(
		typeof text === "string" &&
			text.length <= max &&
			encoder.encode(text).length <= max,
	);
	const value = JSON.parse(text);
	check(canonical(value) === text);
	return value;
}
function freeze(value) {
	if (value && typeof value === "object") {
		for (const field of Object.values(value)) freeze(field);
		Object.freeze(value);
	}
	return value;
}
function hex(buffer) {
	return Array.from(new Uint8Array(buffer), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
}
function raw(value, size) {
	check(
		typeof value === "string" &&
			value.length === size * 2 &&
			/^[a-f0-9]+$/.test(value),
	);
	return Uint8Array.from(value.match(/../g), (s) => Number.parseInt(s, 16));
}
async function sha(text) {
	return hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

// The full private P2.1y2 replay projection pinned by the release reducer,
// not just the public summary hash or a remote verdict supplied in a command.
const replayHash =
	"7a7d15a78611eb77277a5bd909a259a8f5b69f4c3111305105b0212ef0bbf50e";

// Shared bounded, canonical wire primitives; no signing or caller-selected trust.
export {
	canonical,
	check,
	encoder,
	exact,
	freeze,
	hex,
	id,
	limit,
	parse,
	raw,
	replayHash,
	roles,
	sha,
	validHash,
};
