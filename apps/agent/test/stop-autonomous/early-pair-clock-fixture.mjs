// Miniflare only. Preserve SQLite and the real alarm API, moving the underlying
// alarm to 2080 while the host delivers the test's virtual wakes explicitly.
const shift = Date.UTC(2080, 0, 1) - Date.UTC(2026, 11, 28);
let time = Date.UTC(2026, 11, 29, 23, 30);
export const now = () => time;
export function advance(at) {
	if (!Number.isSafeInteger(at) || at < time) throw Error("INVALID_TIME");
	time = at;
}
export function clockStorage(storage) {
	return {
		sql: storage.sql,
		transactionSync: (fn) => storage.transactionSync(fn),
		sync: () => storage.sync(),
		deleteAlarm: () => storage.deleteAlarm(),
		setAlarm: (at) => storage.setAlarm(at + shift),
		async getAlarm() {
			const due = await storage.getAlarm();
			return due === null ? null : due - shift;
		},
	};
}
