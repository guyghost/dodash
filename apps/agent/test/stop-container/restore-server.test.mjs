import { once } from "node:events";
import { Server } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const compute = vi.hoisted(() => vi.fn());
vi.mock("../../scripts/paper-stop-collector-engine.mjs", () => ({
	computeRestoreStep: compute,
}));
vi.mock("../../scripts/paper-stop-collector-fixture.mjs", () => ({
	syntheticCollectorResponses: () => [],
}));

let server, base;
beforeEach(async () => {
	vi.resetModules();
	compute.mockReset();
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	// The production entrypoint owns its listener. Bind a real HTTP server to
	// loopback and an ephemeral port rather than exposing the container port.
	const listen = Server.prototype.listen;
	vi.spyOn(Server.prototype, "listen").mockImplementationOnce(
		function (port, host) {
			expect([port, host]).toEqual([8080, "0.0.0.0"]);
			server = this;
			return listen.call(this, 0, "127.0.0.1");
		},
	);
	const argv = process.argv;
	try {
		process.argv = argv.slice(0, 2);
		await import("./restore.mjs");
	} finally {
		process.argv = argv;
	}
	if (!server.listening) await once(server, "listening");
	base = `http://127.0.0.1:${server.address().port}`;
});
async function destroy() {
	if (!server?.listening) return;
	const stopped = once(server, "close");
	server.close();
	await stopped;
}
afterEach(async () => {
	await destroy();
	server = undefined;
	vi.useRealTimers();
	vi.restoreAllMocks();
});
async function request(path, method = "POST", body) {
	const res = await fetch(base + path, {
		method,
		body,
		headers: { connection: "close" },
	});
	return { status: res.status, text: await res.text() };
}
const health = () => request("/health", "GET");
const conflict = { status: 409, text: "" };

it("V5: latches before computing, survives delivery and rejects duplicates until explicit destruction", async () => {
	const running = Promise.withResolvers(),
		pending = Promise.withResolvers();
	compute.mockImplementation(() => {
		running.resolve();
		return pending.promise;
	});
	expect(await health()).toEqual({ status: 200, text: "ok" });
	expect(await request("/other")).toEqual({ status: 403, text: "" });
	const first = request("/12");
	await running.promise;
	expect(await request("/13")).toEqual(conflict);
	const snapshot = "x".repeat(196039);
	pending.resolve({ snapshot, steps: 12 });
	const response = await first;
	expect(response.status).toBe(200);
	expect(JSON.parse(response.text).snapshot === snapshot).toBe(true);
	expect(server.listening).toBe(true);
	expect(await health()).toEqual({ status: 200, text: "ok" });
	expect(await request("/12")).toEqual(conflict);
	expect(await request("/13")).toEqual(conflict);
	expect(compute).toHaveBeenCalledTimes(1);
	await destroy();
	expect(server.listening).toBe(false);
});

it.each([
	["INVALID_SNAPSHOT", 400],
	["private engine failure", 500],
])("V5: %s yields an empty %i without rearming", async (message, status) => {
	compute.mockRejectedValue(Error(message));
	expect(await request("/13", "POST", "prior")).toEqual({ status, text: "" });
	expect(compute).toHaveBeenCalledWith(13, "prior", []);
	expect(await health()).toEqual({ status: 200, text: "ok" });
	expect(await request("/13")).toEqual(conflict);
	expect(compute).toHaveBeenCalledTimes(1);
});

it("V5: even an invalid bootstrap body consumes admission and cannot extend the 285s deadline", async () => {
	const exit = vi.spyOn(process, "exit").mockImplementation(() => {});
	vi.advanceTimersByTime(280000);
	expect(await request("/12", "POST", "unexpected")).toEqual({
		status: 400,
		text: "",
	});
	expect(await request("/12")).toEqual(conflict);
	expect(compute).not.toHaveBeenCalled();
	vi.advanceTimersByTime(4999);
	expect(exit).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(exit).toHaveBeenCalledExactlyOnceWith(2);
});
