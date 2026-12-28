// Local workerd bridge. One persistent stdio connection into a network-less
// container, no host port, credentials, mounts, or shell inside the image.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { earlyEndpoint } from "./early-engine-wire.mjs";

const exec = promisify(execFile);
const docker = async (...args) =>
	(await exec("docker", args, { timeout: 30000 })).stdout.trim();
const client = `const http=require('node:http');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const [id,method,body]=JSON.parse(line);
 const req=http.request({host:'127.0.0.1',port:8080,path:'/early/v1',method,headers:{'content-type':'application/json'}},res=>{
 let data='';res.setEncoding('utf8');res.on('data',s=>{data+=s;if(data.length>1048576)process.exit(2)});
 res.on('end',()=>console.log(JSON.stringify([id,res.statusCode,data])));
 });req.on('error',()=>console.log(JSON.stringify([id,0,''])));req.end(body);
});`;
// Emulating AMD64 on ARM may need several physical cores. The uncapped
// functional check is not a measurement of standard-2 capacity.
export function earlyLinux(
	image,
	{ emulated = false, diagnosticArm = false } = {},
) {
	assert.ok(!(diagnosticArm && emulated));
	assert.ok(!emulated || process.arch === "arm64");
	assert.match(image, /^sha256:[a-f0-9]{64}$/);
	let container,
		removal,
		processHandle,
		serial = 0,
		starts = 0,
		requests = 0;
	const pending = new Map();
	async function start() {
		assert.ok(!container);
		container = await docker(
			"run",
			"--pull=never",
			"--platform",
			diagnosticArm ? "linux/arm64" : "linux/amd64",
			"-d",
			"--network=none",
			"--read-only",
			"--cap-drop=ALL",
			"--security-opt=no-new-privileges",
			"--pids-limit=128",
			"--memory=6g",
			...(emulated ? [] : ["--cpus=1"]),
			image,
		);
		assert.match(container, /^[a-f0-9]{64}$/);
		removal = undefined;
		starts++;
		const child = spawn(
			"docker",
			[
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
	async function remove(id) {
		disconnect(processHandle);
		assert.equal(await docker("rm", "-f", id), id);
		container = undefined;
	}
	function destroy() {
		// The service STOP and the harness finally can overlap. Keep even a
		// rejected removal until a new container is positively identified.
		if (container) removal ??= remove(container);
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
			stopped: !container,
			image,
			profile: diagnosticArm
				? "ARM_DIAGNOSTIC"
				: emulated
					? "AMD64_EMULATED"
					: "AMD64_1CPU",
		}),
	};
}
