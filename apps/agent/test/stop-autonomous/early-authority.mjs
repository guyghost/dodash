// Runtime versions/image come from the private pair, never the mailbox.
import { createEarlyAdmission } from "./early-admission.mjs";
import { authorityProof } from "./early-authority-proof.mjs";

export { validateEarlyTrust } from "./early-authority-proof.mjs";
export async function createEarlyAuthority(options) {
	try {
		const { owner, now } = options;
		const { target, qualify, grant } = await authorityProof(options);
		return Object.freeze({
			target,
			qualify,
			admission(storage, q) {
				return createEarlyAdmission({ storage, owner, now, pins: grant(q) });
			},
		});
	} catch {
		throw Error("BLOCKED");
	}
}
