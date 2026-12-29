// Values shared by the private qualification adapters only. Neither receipt
// authenticates the source of the exports; x64 still pins both deployments.
export const validVersion = (value) =>
	typeof value === "string" &&
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
		value,
	);
export const validToken = (value) => validVersion(value) && value[14] === "4";

export function exactFrame(message, keys, reply = false) {
	if (!message || Object.getPrototypeOf(message) !== Object.prototype)
		return false;
	// workerd attaches a disposer to RPC results, not to the sent payload.
	const dispose =
		reply && Object.getOwnPropertyDescriptor(message, Symbol.dispose);
	const transport =
		dispose && !dispose.enumerable && typeof dispose.value === "function";
	return (
		Reflect.ownKeys(message).length === keys.length + (transport ? 1 : 0) &&
		keys.every((key) => Object.hasOwn(message, key))
	);
}

export function validOpening(ticket, ownerVersion, probe) {
	return (
		exactFrame(ticket, ["opening", "controller", "probe"]) &&
		Number.isSafeInteger(probe) &&
		probe === ticket.probe &&
		probe % 60000 === 0 &&
		probe >= Date.UTC(2026, 11, 28, 22) &&
		probe <= Date.UTC(2027, 0, 2, 21, 30) &&
		validToken(ticket.opening) &&
		validVersion(ticket.controller) &&
		validVersion(ownerVersion) &&
		new Set([ticket.opening, ticket.controller, ownerVersion]).size === 3
	);
}

export function validClosure(receipt, ticket, lastPulse) {
	return (
		exactFrame(
			receipt,
			["status", "confirmed", "opening", "owner", "pulse", "closing"],
			true,
		) &&
		receipt.status === "STOPPED" &&
		receipt.confirmed === true &&
		validOpening(ticket, receipt.owner, ticket?.probe) &&
		receipt.opening === ticket.opening &&
		receipt.pulse === lastPulse &&
		validToken(lastPulse) &&
		validToken(receipt.closing) &&
		new Set([
			ticket.controller,
			receipt.owner,
			receipt.opening,
			lastPulse,
			receipt.closing,
		]).size === 5
	);
}
