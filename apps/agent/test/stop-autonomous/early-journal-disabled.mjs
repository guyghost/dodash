// Existing rehearsal bundles must not import EARLY code or admit its journals.
export function isEarlyPolicy() {
	return false;
}
export function isEarlyJournal() {
	return false;
}
