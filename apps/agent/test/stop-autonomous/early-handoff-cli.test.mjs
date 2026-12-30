import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { waitForHandoff } from "./early-handoff-wait.mjs";

const authorization = "NOT_AUTHORIZED";
function cli(status, ...args) {
	const cmd = join(import.meta.dirname, "early-handoff-cli.mjs");
	const result = spawnSync(
		process.execPath,
		["--no-experimental-fetch", "--no-warnings", cmd, ...args],
		{ encoding: "utf8", env: {}, input: "", timeout: 10000 },
	);
	expect(result.status).toBe(status);
	expect(result.stderr).toBe("");
	const report = JSON.parse(result.stdout);
	expect(result.stdout).toBe(`${JSON.stringify(report)}\n`);
	return report;
}

it("K3: CLI outputs only the reproducible non-authorizing projection with injected delay", () => {
	const nominal = {
		scenario: "NOMINAL",
		phase: "complete",
		reason: null,
		missing: [],
		injectedMs: 0,
		measuredMs: null,
		marginMs: 240000,
		authorization,
	};
	expect(cli(0)).toEqual(nominal);
	expect(cli(0)).toEqual(nominal);
	expect(cli(0, "--scenario", "SHORT_WATCH", "--delay-ms", "299999")).toEqual({
		...nominal,
		scenario: "SHORT_WATCH",
		injectedMs: 299999,
		marginMs: 1,
	});
	expect(cli(1, "--delay-ms", "240000")).toEqual({
		...nominal,
		phase: "failed",
		reason: "EXPIRED",
		injectedMs: 240000,
		marginMs: 0,
	});
	expect(cli(1, "--scenario", "VETO")).toEqual({
		...nominal,
		scenario: "VETO",
		phase: "halted",
		reason: "STOP",
		missing: ["APPROVAL", "OBSERVER"],
	});
}, 30000);

it.each([
	["--interactive"],
	["--interactive", "--delay-ms", "0"],
	["--scenario", "INTERACTIVE"],
	["--scenario", "private-detail"],
	["--input", "private-file"],
	["--delay-ms"],
	["--delay-ms", "-1"],
	["--delay-ms", "1.5"],
	["--delay-ms", "1800001"],
	["--delay-ms", "5", "--delay-ms", "4"],
])(
	"K3: rejects non-TTY or foreign input %s without echoing it",
	(...args) => {
		expect(cli(2, ...args)).toEqual({
			phase: "failed",
			reason: "BLOCKED",
			authorization,
		});
	},
	15000,
);

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});
it.each(["enter", "veto", "eof", "timeout"])(
	"K3: measured wait uses monotonic elapsed time, restores terminal on %s",
	async (mode) => {
		vi.useFakeTimers();
		const input = Object.assign(new EventEmitter(), {
			isTTY: true,
			setRawMode: vi.fn(),
			pause: vi.fn(),
			resume: vi.fn(),
		});
		const output = { isTTY: true, write: vi.fn() };
		const wait = waitForHandoff(500, input, output);
		vi.advanceTimersByTime(mode === "timeout" ? 500 : 123);
		if (mode === "eof") input.emit("end");
		else if (mode !== "timeout")
			input.emit(
				"data",
				Buffer.from(mode === "enter" ? "\r" : "private-detail"),
			);
		expect(await wait).toEqual({
			veto: mode !== "enter",
			delayMs: mode === "timeout" ? 500 : 123,
		});
		expect(input.setRawMode.mock.calls).toEqual([[true], [false]]);
		expect(input.eventNames()).toEqual([]);
		expect(input.pause).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
		expect(output.write).toHaveBeenCalledOnce();
		expect(output.write.mock.calls[0][0]).not.toContain("private-detail");
	},
);
