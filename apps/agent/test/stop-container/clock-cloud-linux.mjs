import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { createClockCloudImage } from "./clock-cloud-context.mjs";
import { requestClockPort } from "./clock-cloud-port.mjs";

// Keep the HTTP client inside the isolated network namespace. A single pipe
// avoids paying process startup at every 5 s boundary. It carries no commands.
const client = `const read=require('node:readline').createInterface({input:process.stdin});
const requestClockPort=${requestClockPort.toString()};
(async()=>{for await(const line of read){
 const [path,body]=JSON.parse(line);
 const response=await requestClockPort(8080,path,body);
 process.stdout.write(JSON.stringify(response)+'\\n');
}})().catch(()=>process.exit(1));`;
const docker = async (args, timeout = 10000) =>
	(
		await promisify(execFile)("docker", args, { timeout, maxBuffer: 1048576 })
	).stdout.trim();
function check(ok) {
	if (!ok) throw Error("INVALID_LINUX");
}
export async function linuxPort(root) {
	const dir = join(root, "image"),
		iid = join(root, "iid");
	await createClockCloudImage(dir);
	await docker(
		[
			"build",
			"--pull=false",
			"--platform",
			"linux/amd64",
			"--network",
			"none",
			"--provenance=false",
			"--iidfile",
			iid,
			dir,
		],
		180000,
	);
	const image = readFileSync(iid, "utf8").trim();
	check(/^sha256:[a-f0-9]{64}$/.test(image));
	let id, processIO, lines, closing;
	const name = `dodash-clock-${randomUUID()}`;
	let launching;
	async function start() {
		check(!id && !closing);
		id = await docker(
			[
				"run",
				"--name",
				name,
				"--pull=never",
				"--platform",
				"linux/amd64",
				"--network",
				"none",
				"--read-only",
				"--cap-drop",
				"ALL",
				"--security-opt",
				"no-new-privileges",
				"--tmpfs",
				"/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777",
				"--pids-limit",
				"128",
				"--detach",
				image,
			],
			25000,
		);
		check(/^[0-9a-f]{64}$/.test(id));
		const config = JSON.parse(
			await docker(["inspect", "--format", "{{json .}}", id]),
		);
		check(
			config.Config.Image === image &&
				config.State.Running &&
				config.Config.User === "node" &&
				config.HostConfig.NetworkMode === "none" &&
				config.HostConfig.ReadonlyRootfs,
		);
		processIO = spawn(
			"docker",
			["exec", "-i", id, "node", "--no-experimental-fetch", "-e", client],
			{ stdio: ["pipe", "pipe", "ignore"] },
		);
		const reader = createInterface({ input: processIO.stdout });
		processIO.on("error", () => reader.close());
		processIO.stdin.on("error", () => reader.close());
		lines = reader[Symbol.asyncIterator]();
	}
	async function send(path, body) {
		check(!closing && processIO?.exitCode === null);
		processIO.stdin.write(`${JSON.stringify([path, body])}\n`);
		const { done, value } = await lines.next();
		check(!done);
		return JSON.parse(value);
	}
	async function cleanup() {
		// Resolve a concurrent launch before looking for its container.
		await launching?.catch(() => undefined);
		processIO?.stdin.end();
		// Match our random name AND image, including a lost docker run response.
		const owned = await docker([
			"ps",
			"-aq",
			"--no-trunc",
			"--filter",
			`name=^/${name}$`,
		]);
		if (owned) {
			check(/^[0-9a-f]{64}$/.test(owned) && (!id || owned === id));
			check(
				(await docker(["inspect", "--format", "{{.Config.Image}}", owned])) ===
					image,
			);
			check((await docker(["rm", "-f", owned])) === owned);
		}
		check(!(await docker(["ps", "-aq", "--filter", `name=^/${name}$`])));
		processIO?.kill();
	}
	return {
		image,
		launch() {
			check(!launching && !closing);
			launching = start();
			return launching;
		},
		send,
		destroy() {
			closing ??= cleanup();
			return closing;
		},
	};
}
