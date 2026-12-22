import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STOP_CAMPAIGN as grid } from "@dodash/models";
import { afterEach, expect, it, vi } from "vitest";
import {
	prepareStopCampaign,
	simulateStopCampaign,
} from "./paper-stop-campaign.mjs";
import { createCampaignJournal } from "./paper-stop-campaign-storage.mjs";

const cli = fileURLToPath(
	new URL("./paper-stop-campaign.mjs", import.meta.url),
);
function run(status, ...args) {
	const result = spawnSync(process.execPath, [cli, ...args], {
		encoding: "utf8",
	});
	expect(result.status, result.stderr).toBe(status);
	return JSON.parse(result.stdout);
}
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "stop-week-"));
	return {
		file: join(dir, "week.sqlite"),
		clean: () => rmSync(dir, { recursive: true, force: true }),
	};
}
const digest = (file) =>
	createHash("sha256").update(readFileSync(file)).digest("hex");
afterEach(() => vi.unstubAllGlobals());
it("V3: preflight is never authorization and expires at the frozen start", () => {
	const plan = prepareStopCampaign(grid.startAt - 1);
	expect(plan).toMatchObject({
		state: "blocked",
		arm: "NOT_AUTHORIZED",
		code: "MISSING_EVIDENCE",
		volumes: { totalPosts: 491904 },
	});
	expect(plan.missing).toHaveLength(6);
	expect(prepareStopCampaign(grid.startAt).code).toBe("EXPIRED");
	expect(run(2, "prepare").candidateSha256).toBe(plan.candidateSha256);
});
it("V2: no market command, no creation by report, no overwrite or import of a foreign journal", () => {
	const { file, clean } = fixture();
	try {
		for (const cmd of ["arm", "report"])
			expect(run(1, cmd, file).status).toBe("CAMPAIGN_REFUSED");
		expect(existsSync(file)).toBe(false);
		writeFileSync(file, "foreign");
		for (const cmd of ["simulate", "report"])
			expect(run(1, cmd, file).status).toBe("CAMPAIGN_REFUSED");
		expect(readFileSync(file, "utf8")).toBe("foreign");
	} finally {
		clean();
	}
});
it("V2: reports a pending reservation without inventing results or marking it lost", () => {
	const { file, clean } = fixture();
	try {
		const journal = createCampaignJournal(file);
		try {
			const runId = grid.localId;
			journal.append({
				type: "SIMULATE",
				runId,
				now: grid.startAt - 1,
				revision: 0,
			});
			journal.append({
				type: "TICK",
				runId,
				now: grid.firstDueAt,
				revision: 1,
			});
		} finally {
			journal.close();
		}
		const before = digest(file);
		expect(run(2, "report", file)).toMatchObject({
			status: "pending",
			events: 2,
			totalPosts: 4,
			decisions: 0,
			days: [],
			fast: { coverage: null },
			slow: { coverage: null },
		});
		expect(digest(file)).toBe(before);
	} finally {
		clean();
	}
});
it("V2: resumes once, reconciles seven days and counts each shared read once", () => {
	const { file, clean } = fixture();
	const fetch = vi.fn(() => {
		throw Error("offline");
	});
	vi.stubGlobal("fetch", fetch);
	try {
		const week = simulateStopCampaign(file);
		expect(fetch).not.toHaveBeenCalled();
		expect(week).toMatchObject({
			status: "ended",
			cursor: 2016,
			events: 4033,
			nextDueAt: null,
			decisions: 8064,
			candleRows: 16924,
			totalPosts: 249756,
			fast: { eligible: 241740, valid: 239559, skipped: 48, failed: 2133 },
			slow: { eligible: 80580, valid: 79853, skipped: 16, failed: 711 },
		});
		expect(week.days).toHaveLength(7);
		expect(week.totalPosts).toBe(week.fast.attempts + week.candlePosts);
		for (const [i, d] of week.days.entries()) {
			expect(d).toMatchObject({
				day: i + 1,
				date: `2027-03-0${i + 3}`,
				complete: true,
				batches: 288,
				fast: { skipped: i === 3 ? 48 : 0 },
				slow: { skipped: i === 3 ? 16 : 0 },
			});
		}
		const before = digest(file);
		expect(run(0, "report", file)).toEqual(week);
		expect(digest(file)).toBe(before);
	} finally {
		clean();
	}
}, 60000);
