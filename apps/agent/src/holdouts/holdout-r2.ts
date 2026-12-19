import {
	type PaperHoldoutControl,
	type PaperHoldoutScheduleResult,
	type PaperHoldoutStudy,
	resolvePaperHoldoutSchedule,
	runPaperHoldoutSchedule,
} from "@dodash/models";
import {
	captureEnvelope,
	SourceUnavailable,
	verifyEnvelope,
} from "../../../../packages/backtest/scripts/holdout-cloud.js";

type Simulation = {
	fetcher: typeof fetch;
	now: () => number;
	namespace: string;
};

export function holdoutR2Key(study: PaperHoldoutStudy, namespace?: string) {
	if (study !== "ABC" && study !== "BREAKOUT") throw Error("STUDY");
	const key = `v1/${study}.jsonl`;
	if (namespace === undefined) return key;
	if (
		typeof namespace !== "string" ||
		!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(namespace)
	)
		throw Error("NAMESPACE");
	return `simulation/${namespace}/${key}`;
}

// Le Durable Object appelant sérialise le réveil et persiste le contrôle.
export async function runR2Study(
	study: PaperHoldoutStudy,
	control: PaperHoldoutControl,
	bucket: Pick<R2Bucket, "get" | "put">,
	simulation?: Simulation,
): Promise<PaperHoldoutScheduleResult> {
	const simulated = simulation !== undefined;
	const now = simulated ? simulation.now : Date.now;
	const fetcher = simulated ? simulation.fetcher : globalThis.fetch;
	const key = holdoutR2Key(
		study,
		simulated ? (simulation.namespace ?? "") : undefined,
	);
	function beforeRequest() {
		const decision = resolvePaperHoldoutSchedule({
			study,
			control,
			now: now(),
			archive: { type: "ARCHIVE_ABSENT" },
		});
		if (decision !== "CAPTURE") throw new SourceUnavailable("WINDOW");
	}
	return runPaperHoldoutSchedule(
		{ study, control, event: "TICK" },
		{
			now,
			async inspect() {
				const object = await bucket.get(key);
				if (object === null) return { type: "ARCHIVE_ABSENT" };
				const bytes = new Uint8Array(await object.arrayBuffer());
				try {
					const sha256 = verifyEnvelope(study, bytes, now(), simulated);
					return { type: "ARCHIVE_VALID", sha256 };
				} catch {
					return { type: "ARCHIVE_INVALID" };
				}
			},
			async capture() {
				let bytes: Uint8Array;
				try {
					bytes = await captureEnvelope(
						study,
						fetcher,
						beforeRequest,
						simulated,
					);
				} catch (error) {
					return error instanceof SourceUnavailable
						? "SOURCE_UNAVAILABLE"
						: "IO_FAILED";
				}
				try {
					const written = await bucket.put(key, bytes, {
						onlyIf: { etagDoesNotMatch: "*" },
					});
					return written === null ? "CAPTURE_CONFLICT" : "CAPTURE_WRITTEN";
				} catch {
					// Réponse perdue : une seule relecture, jamais un second PUT.
					return "CAPTURE_CONFLICT";
				}
			},
		},
	);
}
