// Local workerd bridge. One persistent stdio connection into a network-less
// container, no host port, credentials, mounts, or shell inside the image.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { arch, availableParallelism, machine, platform } from "node:os";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { earlyEndpoint } from "./early-engine-wire.mjs";

const exec = promisify(execFile);
const local = "--host=unix:///var/run/docker.sock";
const docker = async (...args) =>
	(await exec("docker", [local, ...args], { timeout: 30000 })).stdout.trim();
const pinned =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";

// --platform alone can silently select emulation. Require the host, local
// daemon and immutable image to agree before each launch (including recovery).
async function preflight() {
	const info = await docker(
		"info",
		"--format",
		"{{.OSType}}/{{.Architecture}} {{.NCPU}} {{.MemTotal}}",
	);
	const [system, cpus, bytes] = info.split(" ");
	assert.ok(
		/^linux\/(?:x86_64|amd64)$/.test(system) &&
			Number.isSafeInteger(Number(cpus)) &&
			Number(cpus) >= 4 &&
			Number.isSafeInteger(Number(bytes)) &&
			Number(bytes) >= 12 * 2 ** 30,
		"INVALID_DAEMON",
	);
	assert.equal(
		await docker(
			"image",
			"inspect",
			"--format",
			"{{.Os}}/{{.Architecture}} {{.Id}}",
			pinned,
		),
		`linux/amd64 ${pinned}`,
		"INVALID_IMAGE",
	);
}
const client = `const http=require('node:http');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const [id,method,body]=JSON.parse(line);
 const req=http.request({host:'127.0.0.1',port:8080,path:'/early/v1',method,headers:{'content-type':'application/json'}},res=>{
 let data='';res.setEncoding('utf8');res.on('data',s=>{data+=s;if(data.length>1048576)process.exit(2)});
 res.on('end',()=>console.log(JSON.stringify([id,res.statusCode,data])));
 });req.on('error',()=>console.log(JSON.stringify([id,0,''])));req.end(body);
});`;
export function earlyLinux(image, ...overrides) {
	assert.equal(overrides.length, 0, "INVALID_PROFILE");
	assert.equal(image, pinned, "INVALID_IMAGE");
	assert.ok(
		platform() === "linux" &&
			arch() === "x64" &&
			machine() === "x86_64" &&
			availableParallelism() >= 4,
		"NATIVE_LINUX_X64_REQUIRED",
	);
	let container,
		opening,
		removal,
		processHandle,
		serial = 0,
		starts = 0,
		requests = 0;
	const pending = new Map();
	async function start() {
		assert.ok(!container && !opening);
		removal = undefined;
		opening = launch();
		try {
			await opening;
			assert.ok(!removal, "STOP");
		} finally {
			opening = undefined;
		}
	}
	async function launch() {
		await preflight();
		if (removal) return;
		container = await docker(
			"run",
			"--pull=never",
			"--platform",
			"linux/amd64",
			"-d",
			"--network=none",
			"--read-only",
			"--cap-drop=ALL",
			"--security-opt=no-new-privileges",
			"--pids-limit=128",
			"--memory=12g",
			"--cpus=4",
			image,
		);
		assert.match(container, /^[a-f0-9]{64}$/);
		starts++;
		if (removal) return;
		const child = spawn(
			"docker",
			[
				local,
				"exec",
				"-i",
				container,
				"node",
				"--no-experimental-fetch",
				"-e",
				client,
			],
			{ stdio: ["pipe", "pipe", "ignore"] },
		);
		processHandle = child;
		const lost = () => disconnect(child);
		child.on("error", lost);
		child.stdin.on("error", lost);
		child.on("close", lost);
		createInterface({ input: child.stdout }).on("line", (line) => {
			// Docker can write a diagnostic instead of JSON if STOP races exec.
			if (child !== processHandle) return;
			try {
				const [id, status, body] = JSON.parse(line);
				const waiter = pending.get(id);
				if (!waiter) return;
				if (!status) waiter.reject(Error("UNCERTAIN"));
				else
					waiter.resolve(
						new Response(body || null, {
							status,
							headers: { "content-type": "application/json" },
						}),
					);
				pending.delete(id);
			} catch {
				lost();
			}
		});
	}
	function disconnect(child) {
		if (!child || child !== processHandle) return;
		processHandle = undefined;
		for (const waiter of pending.values()) waiter.reject(Error("UNCERTAIN"));
		pending.clear();
		child.stdin.end();
	}
	async function remove() {
		if (opening) await opening;
		if (!container) return;
		disconnect(processHandle);
		assert.equal(await docker("rm", "-f", container), container);
		container = undefined;
	}
	function destroy() {
		// STOP may race preflight, Docker startup, or the harness finally.
		// Never confirm closure until any in-flight launch has settled.
		if (opening || container) removal ??= remove();
		return removal ?? Promise.resolve();
	}
	async function request(url, { body, method }) {
		assert.equal(url, earlyEndpoint);
		assert.ok(container && processHandle && ["GET", "POST"].includes(method));
		if (method === "POST") requests++;
		const id = ++serial;
		const waiter = Promise.withResolvers();
		pending.set(id, waiter);
		processHandle.stdin.write(`${JSON.stringify([id, method, body ?? ""])}\n`);
		return waiter.promise;
	}
	async function service(req) {
		if (req.url === "http://local/start") {
			await start();
			// An exception crossing Miniflare's service shim is an HTTP 500, not a
			// connection refusal. Wait for TCP here; the Worker checks the denial too.
			for (let i = 0; i < 20; i++) {
				const ready = await request(earlyEndpoint, { method: "GET" }).catch(
					() => null,
				);
				if (ready) {
					assert.equal(ready.status, 403);
					return new Response(null, { status: 204 });
				}
				await new Promise((resolve) => setTimeout(resolve, 300));
			}
			throw Error("EXPIRED");
		}
		if (req.url === "http://local/stop") {
			await destroy();
			return new Response(null, { status: 204 });
		}
		return request(req.url, { method: req.method, body: await req.text() });
	}
	return {
		start,
		destroy,
		service,
		request,
		summary: () => ({
			starts,
			requests,
			stopped: !opening && !container,
			image,
			profile: "AMD64_4CPU",
		}),
	};
}
