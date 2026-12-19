import { isPaperHoldoutControl, type PaperHoldoutStudy } from "@dodash/models";
import { runR2Study } from "./holdout-r2.js";

// One instance per named DO. The in-memory gate is acquired before any await;
// after eviction the next tick reconciles the immutable R2 proof first.
export function createHoldoutWake(
	storage: Pick<DurableObjectStorage, "get" | "put">,
	bucket: Pick<R2Bucket, "get" | "put">,
) {
	let busy = false;
	return async (study: PaperHoldoutStudy) => {
		if (busy) return { code: "BUSY", sha256: null } as const;
		busy = true;
		try {
			const saved = await storage.get<unknown>(study);
			const control =
				saved === undefined
					? { state: "WAITING" as const, sha256: null }
					: saved;
			if (!isPaperHoldoutControl(control)) throw Error("CONTROL");
			const result = await runR2Study(study, control, bucket);
			await storage.put(study, result.control);
			return { code: result.code, sha256: result.control.sha256 };
		} finally {
			busy = false;
		}
	};
}
