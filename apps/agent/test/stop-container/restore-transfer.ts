type Phase =
	| "INTERLOCK"
	| "ALARM"
	| "REPLAY"
	| "RESERVE"
	| "START"
	| "HEALTH"
	| "POST"
	| "HTTP"
	| "ENGINE"
	| "BODY"
	| "OVERSIZE"
	| "JSON"
	| "ENVELOPE"
	| "SIZE"
	| "HASH"
	| "PROOF"
	| "SQL"
	| "SYNC"
	| "DESTROY"
	| "RELOAD"
	| "WINDOW"
	| "SAVED"
	| "STOPPED";
const limit = 2 * 1024 * 1024;
// Never copy an error, header string, snapshot, or transaction payload to telemetry.
export class RestoreTrace {
	revision: 12 | 13 | 14 = 12;
	private phase: Phase = "REPLAY";
	private failed = false;
	mark(phase: Phase, details: { bytes?: number; status?: number } = {}) {
		if (this.failed) return;
		this.phase = phase;
		console.log(
			JSON.stringify({
				event: "TRANSFER",
				revision: this.revision,
				at: Date.now(),
				phase,
				...details,
			}),
		);
	}
	fault() {
		if (this.failed) return;
		this.failed = true;
		console.log(
			JSON.stringify({
				event: "FAULT",
				revision: this.revision,
				at: Date.now(),
				phase: this.phase,
			}),
		);
	}
	async receive(response: Response, signal: AbortSignal): Promise<unknown> {
		const { status } = response;
		this.mark(status === 500 ? "ENGINE" : "HTTP", { status });
		if (status !== 200) throw Error("INVALID_RESPONSE");
		const length = response.headers.get("content-length");
		const expected = length === null ? null : Number(length);
		this.mark("BODY");
		if (expected !== null && (!Number.isSafeInteger(expected) || expected < 0))
			throw Error("INVALID_LENGTH");
		const reader = response.body?.getReader();
		if (!reader) throw Error("EMPTY_BODY");
		const oversized = () => {
			this.mark("OVERSIZE");
			void reader.cancel().catch(() => {});
			throw Error("TOO_LARGE");
		};
		if (expected !== null && expected > limit) oversized();
		const buffer = new Uint8Array(expected ?? limit);
		let bytes = 0;
		try {
			for (;;) {
				signal.throwIfAborted();
				const { done, value } = await reader.read();
				if (done) break;
				if (bytes + value.byteLength > limit) oversized();
				buffer.set(value, bytes);
				bytes += value.byteLength;
			}
		} finally {
			this.markBodySize(bytes);
			reader.releaseLock();
		}
		if (!bytes || (expected !== null && expected !== bytes))
			throw Error("TRUNCATED");
		this.mark("JSON", { bytes });
		return JSON.parse(
			new TextDecoder("utf-8", { fatal: true }).decode(
				buffer.subarray(0, bytes),
			),
		);
	}
	private markBodySize(bytes: number) {
		if (this.phase === "BODY") this.mark("BODY", { bytes });
	}
}
