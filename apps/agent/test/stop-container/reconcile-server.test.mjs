import { EventEmitter } from "node:events";
import { Server } from "node:http";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { compute, settle, advance } = vi.hoisted(() => ({
	compute: vi.fn(),
	settle: vi.fn(),
	advance: vi.fn(),
}));
vi.mock("../../scripts/paper-stop-collector-engine.mjs", () => ({
	computeRestoreStep: compute,
}));
vi.mock("../../scripts/paper-stop-collector-fixture.mjs", () => ({
	syntheticCollectorResponses: () => [],
}));
vi.mock("./reconcile-settlement.mjs", () => ({ settleReconciliation: settle }));
vi.mock("./reconcile-step.mjs", () => ({ advanceReconciliation: advance }));
let handle;
beforeEach(async () => {
	vi.resetModules();
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	compute.mockReset().mockImplementation(async (revision) => ({
		snapshot: `s${revision}`,
		steps: 1,
	}));
	settle.mockReset().mockImplementation((id, _a, _b, exit) => ({
		event: { exit },
		snapshot: id,
	}));
	advance.mockReset().mockImplementation(async (id) => `${id}14`);
	vi.spyOn(Server.prototype, "listen").mockImplementationOnce(
		function (port, host) {
			expect([port, host]).toEqual([8080, "0.0.0.0"]);
			[handle] = this.listeners("request");
			return this;
		},
	);
	await import("./reconcile-server.mjs");
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});
async function request(url, body = "", headers = {}, method = "POST") {
	const req = Object.assign(Readable.from([Buffer.from(body)]), {
		url,
		method,
		headers,
	});
	const res = Object.assign(new EventEmitter(), {
		writeHead(status, fields) {
			this.status = status;
			this.fields = fields;
			return this;
		},
		end(text = "") {
			this.text = text;
		},
	});
	await handle(req, res);
	return res;
}
const status = async (...args) => (await request(...args)).status;
it("retains the restore proof but never allows a settlement on boot 12", async () => {
	expect(await status("/other")).toBe(403);
	expect(await status("/health", "", {}, "GET")).toBe(200);
	const res = await request("/12");
	res.emit("finish");
	expect(JSON.parse(res.text)).toMatchObject({
		proof: { scenario: "P2.1k", revision: 12, steps: 1 },
		snapshot: "s12",
	});
	expect(compute).toHaveBeenCalledExactlyOnceWith(12, null, []);
	expect(await status("/settle")).toBe(409);
	expect(await status("/13")).toBe(409);
	expect(await status("/health", "", {}, "GET")).toBe(200);
});
it("admits only one observed exit after /13 finishes on this boot", async () => {
	expect(await status("/settle")).toBe(409);
	const prior = await request("/13", "s12");
	expect(compute).toHaveBeenCalledExactlyOnceWith(13, "s12", []);
	expect(await status("/settle")).toBe(409);
	prior.emit("finish");
	expect(await status("/14")).toBe(409);
	const exit = { quantity: 3, vwap: 165 };
	const first = request("/settle", JSON.stringify(exit));
	expect(await status("/settle")).toBe(409);
	const res = await first;
	expect(res.fields["content-length"]).toBe(Buffer.byteLength(res.text));
	expect(JSON.parse(res.text)).toEqual({
		bootId: JSON.parse(prior.text).proof.bootId,
		control: { event: { exit: null }, snapshot: "control" },
		crossing: { event: { exit }, snapshot: "crossing" },
	});
	expect(settle.mock.calls).toEqual([
		["crossing", "s12", "s13", exit],
		["control", "s12", "s13", null],
	]);
	expect(await status("/settle")).toBe(409);
});
it("consumes settlement on corruption without disclosing the error or retrying", async () => {
	(await request("/13", "s12")).emit("finish");
	settle.mockImplementation(() => {
		throw Error("INVALID_SETTLEMENT");
	});
	expect(await request("/settle", "{}")).toMatchObject({
		status: 400,
		text: "",
	});
	expect(await status("/settle")).toBe(409);
	expect(settle).toHaveBeenCalledTimes(1);
});
it("resumes both stored snapshots on a fresh process without restore or settlement", async () => {
	const res = await request(
		"/14",
		JSON.stringify({ control: "flat", crossing: "corrected" }),
	);
	expect(JSON.parse(res.text)).toEqual({
		bootId: expect.any(String),
		node: process.version,
		platform: process.platform,
		arch: process.arch,
		control: "control14",
		crossing: "crossing14",
	});
	expect(advance.mock.calls).toEqual([
		["control", "flat"],
		["crossing", "corrected"],
	]);
	expect(compute).not.toHaveBeenCalled();
	expect(settle).not.toHaveBeenCalled();
	expect(await status("/14")).toBe(409);
	expect(await status("/settle")).toBe(409);
});
it.each([
	["/12", "bad", {}],
	["/13", "", { "content-length": 1048577 }],
	["/13", "", { "content-encoding": "gzip" }],
	["/14", "{", {}],
	["/14", '{"control":"","crossing":"","extra":1}', {}],
	["/14", '{"control":123}', {}],
])(
	"rejects invalid input on %s and stays latched",
	async (path, body, headers) => {
		expect(await status(path, body, headers)).toBe(400);
		expect(await status("/13")).toBe(409);
		expect(compute).not.toHaveBeenCalled();
		expect(advance).not.toHaveBeenCalled();
	},
);
it("bounds actual bytes, not just declared or character length, without extending deadline", async () => {
	const exit = vi.spyOn(process, "exit").mockImplementation(() => {});
	vi.advanceTimersByTime(284999);
	expect(await status("/13", "é".repeat(524289))).toBe(400);
	expect(compute).not.toHaveBeenCalled();
	expect(exit).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(exit).toHaveBeenCalledExactlyOnceWith(2);
});
it.each(["engine", "oversize"])(
	"never authorizes settlement after %s failure",
	async (failure) => {
		if (failure === "engine") compute.mockRejectedValue(Error("private"));
		else compute.mockResolvedValue({ snapshot: "x".repeat(2097152) });
		const res = await request("/13", "s12");
		res.emit("finish");
		expect(res).toMatchObject({ status: 500, text: "" });
		expect(await status("/13")).toBe(409);
		expect(await status("/settle")).toBe(409);
	},
);
