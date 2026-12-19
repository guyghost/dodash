import { ABC_PROTOCOL, ABC_HOLDOUT as grid } from "@dodash/models";
import { createHoldoutArchive } from "./holdout-archive.js";

const { A, B, C } = ABC_PROTOCOL.arms;
const options = Object.freeze({
	protocol: ABC_PROTOCOL.protocol,
	grid,
	dataFile: "abc-holdout-5m.json",
	manifestFile: "abc-holdout-manifest.json",
	configHashes: Object.freeze({
		A: A.configHash,
		B: B.configHash,
		C: C.configHash,
	}),
	referenceHash: A.configHash,
	parameters: ABC_PROTOCOL,
});
const archive = createHoldoutArchive(options);
const fixture = createHoldoutArchive({ ...options, simulation: true });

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
