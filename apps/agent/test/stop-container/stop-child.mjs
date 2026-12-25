import { fork } from "node:child_process";
// IPC orders STARTED before DONE. Never report the delivery barrier as compute time.
export function runStopChild(entry, snapshot, onStarted) {
	return new Promise((resolve, reject) => {
		const child = fork(entry, [], {
			execArgv: [],
			timeout: 110000,
		});
		let start, done;
		child.once("error", reject);
		child.on("message", (message) => {
			try {
				if (message.type === "STARTED" && start === undefined) {
					start = BigInt(message.start);
					onStarted();
				} else if (message.type === "DONE" && start !== undefined && !done) {
					done = { start, end: BigInt(message.end), result: message.result };
				} else throw Error("INVALID_MESSAGE");
			} catch (error) {
				child.kill();
				reject(error);
			}
		});
		child.once("close", (code) => {
			if (code === 0 && done && done.end > start) resolve(done);
			else reject(Error("CHILD_FAILED"));
		});
		child.send(snapshot);
	});
}
