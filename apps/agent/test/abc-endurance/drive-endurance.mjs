// Operator-only driver. Never imported by the Worker. No retries of /verify.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import {
	ABC_ENDURANCE_NO_ALLOWANCES as allowances,
	estimatePaperAbcEndurance,
	ABC_ENDURANCE_PAID_RATES as rates,
	summarizePaperAbcEndurance,
} from "@dodash/models";
import oracle from "./oracle.json" with { type: "json" };
import { hashCanonical } from "./proof.ts";
export const name = "dodash-paper-abc-endurance";
export const pricing = { rates, allowances };
export const estimate = estimatePaperAbcEndurance({
	...pricing,
	workerRequests: 160,
	logBytes: 100_000_000,
	rowsRead: 1_000_000,
	retentionMonths: 12,
});
const hashes = oracle.proofs.map(hashCanonical);
function count(n) {
	assert(Number.isSafeInteger(n) && n >= 0, "missing counter");
	return n;
}
export function verify(r, version, i, written) {
	const revision = Math.min(144, i - (i > 48 ? 1 : 0));
	const control = i > 145;
	const code =
		i === 48
			? "INTERRUPTED"
			: i === 97
				? "RECONCILED"
				: i === 146
					? "STOPPED"
					: i === 147
						? "VERIFIED_STOP"
						: "COMMITTED";
	const state =
		i === 145
			? "draining"
			: i === 146
				? "stopped"
				: i === 147
					? "completed"
					: "waiting";
	assert(
		r.status === "SIMULATION_ONLY" &&
			r.attempt === i &&
			r.version === version &&
			r.state === state &&
			r.code === code &&
			r.cursor === (i === 48 ? 47 : revision),
		"sequence",
	);
	assert(
		r.proofHash === hashes[revision - 1] &&
			r.snapshots === (control ? 0 : i === 1 ? 8 : 4),
		"parity",
	);
	assert(count(r.operations) === 0 || (!control && i !== 48));
	assert(
		count(r.rowsWritten) + written === r.totalRowsWritten &&
			r.totalRowsWritten < 25000,
	);
	assert(
		count(r.databaseBytes) < 16777216 &&
			count(r.maxRowBytes) < 1950000 &&
			count(r.stateBytes) > 0,
	);
	return {
		revision,
		kind: control
			? "CONTROL"
			: i === 1
				? "INITIAL"
				: i === 48 || i === 97
					? "INCIDENT"
					: "NOMINAL",
		rowsRead: count(r.rowsRead),
		rowsWritten: r.rowsWritten,
		dbBytes: r.databaseBytes,
		rowBytes: r.maxRowBytes,
		stateBytes: r.stateBytes,
	};
}
export function pair(events, ray, version) {
	const matches = events.filter(
		(e) =>
			e.$metadata?.type === "cf-worker-event" &&
			e.$workers?.scriptVersion?.id === version,
	);
	const f = matches.filter(
		(e) => e.$workers.eventType === "fetch" && e.$metadata.rayId === ray,
	);
	if (!f.length) return null;
	assert(f.length === 1 && f[0].$metadata.traceId);
	const d = matches.filter(
		(e) =>
			e.$workers.eventType === "jsrpc" &&
			e.$metadata.traceId === f[0].$metadata.traceId,
	);
	if (!d.length) return null;
	assert(
		d.length === 1 && [...d, ...f].every((e) => e.$workers.outcome === "ok"),
	);
	return {
		workerCpuMs: count(f[0].$workers.cpuTimeMs),
		doCpuMs: count(d[0].$workers.cpuTimeMs),
		doDurationMs: count(d[0].$workers.wallTimeMs),
		logBytes: count(f[0].$metadata.eventSize) + count(d[0].$metadata.eventSize),
	};
}
export async function drive({ version, issued, token, query, save }) {
	assert(
		estimate.verdict === "PASS" && version && /^[a-f0-9]{64}$/.test(token),
	);
	const samples = [],
		rays = new Set();
	let written = 0,
		operations = 0,
		snapshots = 0,
		pauseMs = 0;
	async function post(auth, body) {
		assert(Date.now() - issued < 2640000);
		const t = performance.now();
		const response = await fetch(
			`https://${name}.guyghost.workers.dev/verify`,
			{
				method: "POST",
				redirect: "error",
				signal: AbortSignal.timeout(30000),
				headers: auth ? { authorization: `Bearer ${token}` } : {},
				body,
			},
		);
		const text = await response.text();
		const clientMs = Math.ceil(performance.now() - t);
		assert(clientMs < 30000);
		assert.equal(response.status, !auth || body ? 403 : 200);
		const ray = response.headers.get("cf-ray")?.split("-")[0];
		assert(/^[a-f0-9]{16}$/.test(ray) && !rays.has(ray));
		rays.add(ray);
		if (auth && !body) return { r: JSON.parse(text), clientMs, ray };
	}
	await post(false);
	await post(true, "x");
	for (let i = 1; i <= 147; i++) {
		const { r, clientMs, ray } = await post(true);
		const fields = verify(r, version, i, written);
		written = r.totalRowsWritten;
		operations += r.operations;
		if (i !== 48) snapshots += r.snapshots;
		samples.push({ ...fields, clientMs, invocation: ray, version });
		// Preserve verified counters even if the next response fails before polling.
		save({ samples, operations, snapshots, pauseMs });
		if (i === 73) {
			const start = performance.now();
			await sleep(91000);
			pauseMs = Math.floor(performance.now() - start);
			assert(pauseMs >= 90000);
		}
		if (i === 1 || i % 12 === 0 || i === 73 || i === 147) {
			for (let poll = 0; poll < 10; poll++) {
				await sleep(poll ? 5000 : 2500);
				const events = query();
				if (!events) continue;
				for (const s of samples)
					if (s.doCpuMs === undefined) {
						const data = pair(events, s.invocation, version);
						if (data) Object.assign(s, data);
					}
				if (samples.every((s) => s.doCpuMs !== undefined)) break;
			}
			save({ samples, operations, snapshots, pauseMs });
			assert(
				samples.every((s) => s.doCpuMs !== undefined),
				"telemetry",
			);
			const summary = summarizePaperAbcEndurance({
				...pricing,
				samples,
				coverage: { version, elapsedMs: Date.now() - issued },
			});
			assert.deepEqual(
				summary.failures.filter((k) => k !== "cleanup"),
				[],
			);
			assert(
				samples.reduce((n, s) => n + s.rowsRead, 0) < 1e6 &&
					samples.reduce((n, s) => n + s.logBytes, 0) < 1e8,
			);
			console.log(
				i,
				r.code,
				r.cursor,
				written,
				r.databaseBytes,
				summary.metrics.nominal.doCpuMs.p95,
			);
		}
	}
	assert(operations === 152 && snapshots === 580);
}
