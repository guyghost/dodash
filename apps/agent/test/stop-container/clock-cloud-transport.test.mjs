import { expect, it, vi } from "vitest";
import { clockCloudPort } from "./clock-cloud-port.mjs";
import { driveClockCloud } from "./clock-cloud-transport.mjs";

function fixture(fault) {
	const actions = [];
	const store = {
		reserve: async () => {
			actions.push("reserve");
		},
		ready: async () => {
			actions.push("ready");
		},
		accept: async (frame) => {
			actions.push("sync");
			if (fault === "sync") throw Error("INVALID_JOURNAL");
			return { seq: frame.seq };
		},
		seal: async () => actions.push("seal"),
		stopped: async () => {
			actions.push("stopped");
			return { code: "MATCH" };
		},
		fail: async (code) => {
			actions.push(code);
			return { code };
		},
	};
	const port = {
		async fetch(url, { body }) {
			const path = new URL(url).pathname.slice(1);
			actions.push(path);
			switch (path) {
				case "launch":
					return Response.json({ started: true });
				case "destroy":
					return Response.json({ destroyed: fault !== "destroy" });
				case "health":
					return Response.json({});
				case "start":
					if (fault === "oversized")
						return new Response(" ".repeat(2 * 1024 * 1024 + 1));
					if (fault === "encoding")
						return new Response("{}", {
							headers: { "content-encoding": "gzip" },
						});
					if (fault === "alias") return new Response('{"seq":2,"seq":1}');
					return Response.json({ seq: 1 });
				case "next":
					expect(body).toBe('{"seq":1}');
					if (fault === "lost") throw Error("network");
					if (fault === "hung") return new Promise(() => {});
					return Response.json({ kind: "SEAL" });
				default:
					throw Error("REFUSED");
			}
		},
	};
	return {
		actions,
		run: () => driveClockCloud(store, "P2.1x-injected-v1", port),
	};
}
it("V2: sync precedes ACK; destruction precedes the final verdict", async () => {
	const { actions, run } = fixture();
	expect(await run()).toEqual({ seq: 1, code: "MATCH" });
	expect(actions).toEqual([
		"reserve",
		"launch",
		"health",
		"ready",
		"start",
		"sync",
		"next",
		"seal",
		"destroy",
		"stopped",
	]);
});
it.each([
	["oversized", "INVALID_FRAME"],
	["encoding", "INVALID_FRAME"],
	["alias", "INVALID_FRAME"],
	["sync", "INVALID_JOURNAL"],
	["lost", "UNCERTAIN"],
	["destroy", "SHUTDOWN_FAILED"],
])("V2: %s never retries or reports a match", async (fault, code) => {
	const { actions, run } = fixture(fault);
	expect((await run()).code).toBe(code);
	expect(actions.slice(-2)).toEqual(["destroy", code]);
	expect(actions.filter((a) => a === "next")).toHaveLength(
		["lost", "destroy"].includes(fault) ? 1 : 0,
	);
});
it("V2: absolute timeout destroys a process even when transport ignores abort", async () => {
	vi.useFakeTimers();
	try {
		const { run } = fixture("hung");
		const result = run();
		await vi.advanceTimersByTimeAsync(270001);
		expect((await result).code).toBe("EXPIRED");
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		vi.useRealTimers();
	}
});
it("V2: private adapter denies other hosts and paths, second launch and reused POST", async () => {
	const launch = vi.fn(),
		send = vi.fn(async () => ({ status: 200, text: "{}" })),
		destroy = vi.fn();
	const port = clockCloudPort({ launch, send, destroy });
	for (const [url, status] of [
		["external/launch", 403],
		["local/launch", 200],
		["local/launch", 409],
		["local/next", 409],
		["local/start", 200],
		["local/start", 409],
		["local/destroy", 200],
		["local/next", 403],
	]) {
		const response = await port.handle(
			new Request(`http://${url}`, { method: "POST" }),
		);
		expect(response.status).toBe(status);
	}
	await port.destroy();
	expect(launch).toHaveBeenCalledOnce();
	expect(send).toHaveBeenCalledOnce();
	expect(destroy).toHaveBeenCalledOnce();
});
