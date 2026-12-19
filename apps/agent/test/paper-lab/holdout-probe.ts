import {
	ABC_HOLDOUT,
	BREAKOUT_HOLDOUT,
	resolveCloudHoldoutTick,
} from "@dodash/models";
import { holdoutR2Key, runR2Study } from "../../src/holdouts/holdout-r2.js";

// No client-chosen key, date or transport. Even a configuration mistake must not
// let the smoke test target a production proof.
export async function verifyR2(bucket: R2Bucket, namespace: string) {
	const reports = [];
	for (const study of ["BREAKOUT", "ABC"] as const) {
		const grid = study === "ABC" ? ABC_HOLDOUT : BREAKOUT_HOLDOUT;
		if (resolveCloudHoldoutTick(grid.endAt, grid.endAt) !== study)
			throw Error("DATE");
		const key = holdoutR2Key(study, namespace);
		if (!key.startsWith("simulation/")) throw Error("NAMESPACE");
		let requests = 0;
		const fetcher = async (_url: unknown, init?: RequestInit) => {
			const { coin } = JSON.parse(String(init?.body)).req;
			requests++;
			return Response.json(
				Array.from({ length: grid.warmup + grid.count }, (_, i) => {
					const t = grid.archiveStart + i * grid.intervalMs;
					return {
						s: coin,
						i: "5m",
						t,
						T: t + grid.intervalMs - 1,
						o: "20",
						h: "21",
						l: "19",
						c: "20",
						v: "100",
					};
				}),
			);
		};
		const result = await runR2Study(
			study,
			{ state: "WAITING", sha256: null },
			bucket,
			{ namespace, now: () => grid.endAt, fetcher: fetcher as typeof fetch },
		);
		if (
			result.code !== "COMPLETE" ||
			!result.control.sha256 ||
			![0, 4].includes(requests)
		)
			throw Error("ARCHIVE");
		const old = await bucket.head(key);
		if (
			!old ||
			(await bucket.put(key, "conflict", {
				onlyIf: { etagDoesNotMatch: "*" },
			})) !== null ||
			(await bucket.head(key))?.etag !== old.etag
		)
			throw Error("CONFLICT");
		reports.push({
			study,
			requests,
			bars: 4 * (grid.warmup + grid.count),
			exclusive: true,
		});
	}
	return reports;
}
