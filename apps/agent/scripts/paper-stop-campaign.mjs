import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	STOP_CAMPAIGN as grid,
	preparePaperStopCampaign,
} from "@dodash/models";
import {
	createCampaignJournal,
	openCampaignJournal,
	readCampaignJournal,
} from "./paper-stop-campaign-storage.mjs";

const runId = grid.localId,
	day = 86400000 / grid.intervalMs,
	restart = 3 * day;
const zero = () => ({ eligible: 0, attempts: 0, valid: 0 });
const counts = () => ({ fast: zero(), slow: zero() });
const modes = ["fast", "slow"];
function metric({ eligible, attempts, valid }) {
	return {
		eligible,
		attempts,
		valid,
		skipped: eligible - attempts,
		failed: attempts - valid,
		coverage: eligible ? valid / eligible : null,
	};
}
function metrics(c) {
	return { fast: metric(c.fast), slow: metric(c.slow) };
}
// Synthetic capacity pattern, not a reconstruction of actual position time.
// Revision n accounts for slots in the candle just closed, never after endAt.
function simulateCoverage(cursor) {
	const result = counts();
	const active = cursor < 2 ? 0 : cursor % 5;
	for (let slot = 0; slot < 60; slot++)
		for (let product = 0; product < active; product++) {
			const absolute = cursor * 60 + slot;
			// A one-minute gap on day four, and periodic failed synthetic reads.
			const attempted = cursor !== restart || slot < 13 || slot >= 25;
			const valid = attempted && (absolute + product) % 113 !== 0;
			for (const c of slot % 3 === 0
				? [result.fast, result.slow]
				: [result.fast]) {
				c.eligible++;
				if (attempted) c.attempts++;
				if (valid) c.valid++;
			}
		}
	return result;
}
export function prepareStopCampaign(now) {
	const { candidate, ...report } = preparePaperStopCampaign(now);
	const iso = (t) => new Date(t).toISOString();
	return {
		scope: "OFFLINE_PREFLIGHT",
		...report,
		candidateSha256: createHash("sha256").update(candidate).digest("hex"),
		utc: {
			archiveStart: iso(grid.archiveStart),
			start: iso(grid.startAt),
			end: iso(grid.endAt),
			firstDue: iso(grid.firstDueAt),
			lastDue: iso(grid.lastDueAt),
		},
	};
}
export function reportStopCampaign(file) {
	const { state, events, head } = readCampaignJournal(file);
	const days = [];
	const cumulative = counts();
	let committed = 0;
	for (const event of events) {
		if (event.type !== "COMMIT" || event.revision > state.cursor) continue;
		assert.equal(event.revision, committed + 1);
		if (committed % day === 0)
			days.push({
				day: days.length + 1,
				date: new Date(grid.startAt + committed * grid.intervalMs)
					.toISOString()
					.slice(0, 10),
				batches: 0,
				counts: counts(),
			});
		const bucket = days.at(-1);
		bucket.batches++;
		committed++;
		for (const mode of modes)
			for (const key of ["eligible", "attempts", "valid"]) {
				const value = event.coverage[mode][key];
				bucket.counts[mode][key] += value;
				cumulative[mode][key] += value;
			}
	}
	assert.equal(committed, state.cursor);
	for (const mode of modes)
		assert.deepEqual(cumulative[mode], state.totals[mode]);
	const { candlePosts, candleRows, decisions } = state.totals;
	return {
		scope: "LOCAL_CAPACITY_SIMULATION",
		runId,
		arm: "NOT_AUTHORIZED",
		status: state.status,
		code: state.code,
		head,
		events: events.length,
		cursor: state.cursor,
		nextDueAt: state.dueAt,
		candlePosts,
		candleRows,
		decisions,
		totalPosts: candlePosts + cumulative.fast.attempts,
		...metrics(cumulative),
		days: days.map(({ counts, ...d }) => ({
			...d,
			complete: d.batches === day,
			...metrics(counts),
		})),
	};
}
export function simulateStopCampaign(file) {
	let journal = createCampaignJournal(file);
	try {
		let state = journal.append({
			type: "SIMULATE",
			runId,
			now: grid.startAt - 1,
			revision: 0,
		});
		for (let cursor = 0; cursor < grid.count; cursor++) {
			const now = grid.firstDueAt + cursor * grid.intervalMs;
			if (cursor === restart) {
				const { head } = journal.snapshot();
				journal.close();
				journal = null;
				// Reopen at J4 00:02:05, after the 12 skipped slots from 00:01:05 through 00:02:00.
				journal = openCampaignJournal(
					file,
					grid.startAt + cursor * grid.intervalMs + 125000,
				);
				const resumed = journal.snapshot();
				assert.equal(resumed.head, head);
				assert.deepEqual(resumed.state, state);
				state = resumed.state;
			}
			assert.equal(state.dueAt, now);
			const stamp = { runId, revision: cursor + 1 };
			assert.equal(
				journal.append({ ...stamp, type: "TICK", now }).status,
				"pending",
			);
			state = journal.append({
				...stamp,
				type: "COMMIT",
				now: now + 2000,
				coverage: simulateCoverage(cursor),
			});
			assert.equal(state.cursor, cursor + 1);
		}
		assert.equal(state.status, "ended");
	} finally {
		journal?.close();
	}
	return reportStopCampaign(file);
}
if (import.meta.main) {
	try {
		const [command, file, ...rest] = process.argv.slice(2);
		if (command === "prepare" && file === undefined) {
			console.log(JSON.stringify(prepareStopCampaign(Date.now()), null, 2));
			process.exitCode = 2;
		} else if (
			["simulate", "report"].includes(command) &&
			file?.endsWith(".sqlite") &&
			!rest.length
		) {
			const report =
				command === "simulate"
					? simulateStopCampaign(file)
					: reportStopCampaign(file);
			console.log(JSON.stringify(report, null, 2));
			if (report.status !== "ended") process.exitCode = 2;
		} else throw Error("INVALID_COMMAND");
	} catch {
		console.log(JSON.stringify({ status: "CAMPAIGN_REFUSED" }));
		process.exitCode = 1;
	}
}
