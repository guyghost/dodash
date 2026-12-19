import { createHoldoutArchive } from "./holdout-archive.js";
import { proofFor } from "./holdout-proof.js";

const archive = createHoldoutArchive(proofFor("ABC", false));
const fixture = createHoldoutArchive(proofFor("ABC", true));

// Toute substitution du transport produit une archive de simulation uniquement.
export function captureAbcHoldout(
	directory: string,
	fetcher: typeof fetch,
	beforeRequest?: () => void,
) {
	return (fetcher === globalThis.fetch ? archive : fixture).captureHoldout(
		directory,
		fetcher,
		beforeRequest,
	);
}
export const loadAbcHoldoutInput = archive.loadHoldoutInput;
export const loadAbcHoldoutFixture = fixture.loadHoldoutInput;
