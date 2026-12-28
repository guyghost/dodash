import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { autonomousQualificationImage } from "@dodash/models";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { checkEngineEconomy, checkEngineParity } from "./engine-parity.mjs";
import { createAutonomousImage, createEarlyImage } from "./image.mjs";
import { check } from "./wire.mjs";

// P2.1z4: exercise only the previously qualified local image. No pull or build.
export function probeQualificationImage(test) {
	return probe(autonomousQualificationImage, test);
}

const run = promisify(execFile);
const docker = async (...args) =>
	(
		await run("docker", args, { timeout: 120000, maxBuffer: 4 * 1024 * 1024 })
	).stdout.trim();
const client = `const http=require('node:http');const req=http.request({host:'127.0.0.1',port:8080,path:process.argv[1],method:process.argv[2],headers:{'content-type':'application/json'}},res=>{process.stdout.write(res.statusCode+'\\n');res.pipe(process.stdout)});if(process.argv[2]==='GET')req.end();else process.stdin.pipe(req);`;
// The only connection is loopback *inside* the network-less sandbox. No port
// mapping, bind mount, credentials, optimizer or fixture in the image.
async function probe(image, test) {
	const id = await docker(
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
		image,
	);
	check(/^[0-9a-f]{64}$/.test(id));
	try {
		const args = [
			"exec",
			"-i",
			id,
			"node",
			"--no-experimental-fetch",
			"-e",
			client,
		];
		for (let i = 0; ; i++) {
			try {
				if ((await docker(...args, "/health", "GET")) === "403") break;
			} catch {}
			check(i < 12, "EXPIRED");
			await delay(200);
		}
		return await test(async (url, { body, method, signal }) => {
			check(url === "http://engine/v1" && method === "POST");
			const pending = run("docker", [...args, "/v1", method], {
				signal,
				timeout: 51000,
				maxBuffer: 2 * 1024 * 1024,
			});
			pending.child.stdin.on("error", () => {});
			pending.child.stdin.end(body);
			const { stdout } = await pending;
			check(stdout.startsWith("200\n"));
			return {
				status: 200,
				headers: new Map([["content-type", "application/json"]]),
				body: new Blob([stdout.slice(4)]).stream(),
			};
		});
	} finally {
		check((await docker("rm", "-f", id)) === id, "UNCERTAIN");
	}
}
export async function autonomousImageContextHash(context) {
	const entries = [];
	for (const name of (await readdir(context)).sort())
		entries.push([name, digest(await readFile(join(context, name), "utf8"))]);
	return digest(entries);
}
export function buildEarlyLinux(dir) {
	return build(dir, createEarlyImage);
}
async function build(dir, createImage = createAutonomousImage) {
	const context = join(dir, "context");
	await createImage(context);
	const contextHash = await autonomousImageContextHash(context);
	const meta = join(dir, "build.json");
	await docker(
		"buildx",
		"build",
		"--platform",
		"linux/amd64",
		"--network=none",
		"--provenance=false",
		"--load",
		"--build-arg",
		"SOURCE_DATE_EPOCH=0",
		"--metadata-file",
		meta,
		context,
	);
	const image = JSON.parse(await readFile(meta, "utf8"))[
		"containerimage.digest"
	];
	check(/^sha256:[a-f0-9]{64}$/.test(image));
	const identity = await docker(
		"image",
		"inspect",
		image,
		"--format",
		"{{.Id}} {{.Os}} {{.Architecture}} {{.Config.User}}",
	);
	check(identity === `${image} linux amd64 node`);
	return { image, contextHash };
}
export async function qualifyLinux(first, second) {
	const one = await build(first);
	check(digest(one) === digest(await build(second)));
	const parity = await probe(one.image, checkEngineParity);
	const economy = await probe(one.image, checkEngineEconomy);
	return { ...one, parity, economy };
}
