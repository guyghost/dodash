// Non-Node builds have no DAY authority and must not bundle the offline verifier.
export function isSignedPolicy() {
	return false;
}
export function isSignedJournal() {
	return false;
}
