import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { createClockCloudImage } from "./clock-cloud-context.mjs";
import {
	createClockRemoteCheckpointImage,
	createClockRemoteImage,
} from "./clock-remote-context.mjs";

it("V5: fixed private checkpoint image loads its own child without an HTTP selector or ambient fetch", async () => {
	const root = await mkdtemp(join(tmpdir(), "clock-checkpoint-test-"));
	const exec = promisify(execFile),
		generator = join(import.meta.dirname, "clock-remote-context.mjs"),
		image = join(root, "image");
	try {
		await expect(
			exec(process.execPath, [generator, "--checkpoint"], { cwd: root }),
		).rejects.toMatchObject({
			stderr: expect.stringContaining("NEW_DIRECTORY_REQUIRED"),
		});
		await exec(process.execPath, [generator, "--checkpoint", image]);
		const files = (await readdir(image))
			.filter((name) => name !== "Dockerfile")
			.sort();
		expect(files).toContain("paper-stop-market-clock-checkpoint-child.mjs");
		const recipe = await readFile(join(image, "Dockerfile"), "utf8");
		expect(recipe.trim().split("\n")).toEqual([
			"FROM node:22.23.3-bookworm-slim@sha256:3ed98443660ff48413b5af19ecefce3b9d50845a901a43420d47cc63a9fddbe9",
			"WORKDIR /app",
			`COPY --chmod=0444 ${files.join(" ")} ./`,
			"USER node",
			"EXPOSE 8080",
			'ENTRYPOINT ["/usr/bin/timeout", "--signal=TERM", "--kill-after=2s", "775s", "node", "--no-experimental-fetch", "server.mjs"]',
		]);
		for (const name of files) {
			const source = await readFile(join(image, name), "utf8");
			expect(source).not.toMatch(
				/registerHooks|api\.hyperliquid\.xyz|sourceMappingURL|import\([^)]*\.ts['"]\)/,
			);
			if (name === "server.mjs")
				expect(source).not.toMatch(/createClockCloudServer|clockSimulation/);
		}
		await expect(createClockRemoteCheckpointImage(image)).rejects.toMatchObject(
			{ code: "EEXIST" },
		);
		await writeFile(
			join(root, "probe.mjs"),
			`
 import assert from 'node:assert/strict';
 import {randomUUID,createHash} from 'node:crypto';
 import {mkdirSync} from 'node:fs';
 import {setTimeout as sleep} from 'node:timers/promises';
 import * as server from './image/server.mjs';
 import {clockSimulation,computeMarketWindow,runInjectedCheckpointMarketClock,T,windowCandles} from './image/engine.mjs';
 assert.deepEqual(Object.keys(server),['createClockCheckpointServer']);
 assert.equal(globalThis.fetch,undefined);
 const dir='session';mkdirSync(dir,{mode:0o700});
 await computeMarketWindow(T+60000,windowCandles(T+60000,12),dir);
 const identity={object:'P2.1y2-injected-v1',at:T,version:randomUUID(),image:'sha256:'+'1'.repeat(64),bootId:randomUUID()};
 const effects=clockSimulation(), phases=[],wait=effects.wait;
 effects.wait=async(due,job)=>{if(due>=T+300000&&!phases.includes('CHECKPOINT'))await sleep(1000);return wait(due,job)};
 const session='P2.1x-injected-v1',bootId=identity.bootId;
 let seq=0, digest='0'.repeat(64);
 function mirror(kind,data){
 digest=createHash('sha256').update(JSON.stringify([session,bootId,++seq,digest,kind,data])).digest('hex');
 return {session,bootId,seq,digest,ackAt:effects.sample().now};
 }
 const {proof,checkpoint}=await runInjectedCheckpointMarketClock(dir,effects,new AbortController().signal,mirror,identity,event=>phases.push(event));
 assert.equal(proof.mode,'INJECTED');assert.equal(proof.state.code,'PASS');assert.equal(proof.state.observations,120);
 assert.equal(seq,249);assert.equal(checkpoint.verifiedDigest,digest);
 assert.deepEqual(phases,['OPEN','CHECKPOINT','PUBLISH_ACK','FREEZE','CAUGHT_UP','VERIFIED_ACK']);
 `,
		);
		await exec(process.execPath, ["--no-experimental-fetch", "probe.mjs"], {
			cwd: root,
			env: {},
			timeout: 240000,
			maxBuffer: 16384,
		});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}, 260000);

it("V2: the remote recipe adds a process-level cutoff without changing the local P2.1x bundle", async () => {
	const root = await mkdtemp(join(tmpdir(), "clock-remote-test-"));
	try {
		const local = join(root, "local"),
			remote = join(root, "remote");
		await Promise.all([
			createClockCloudImage(local),
			promisify(execFile)(process.execPath, [
				join(import.meta.dirname, "clock-remote-context.mjs"),
				remote,
			]),
		]);
		const files = await readdir(remote);
		expect(files.sort()).toEqual((await readdir(local)).sort());
		const read = (path) => readFile(join(path, "Dockerfile"), "utf8");
		const recipe = await read(local);
		expect(recipe).toContain(
			'ENTRYPOINT ["node", "--no-experimental-fetch", "server.mjs"]',
		);
		expect(await read(remote)).toBe(
			recipe.replace(
				"ENTRYPOINT [",
				'ENTRYPOINT ["/usr/bin/timeout", "--signal=TERM", "--kill-after=2s", "775s", ',
			),
		);
		expect(recipe).toContain("USER node");
		expect(recipe).toContain("COPY --chmod=0444");
		for (const name of files.filter((n) => n !== "Dockerfile")) {
			const bytes = await readFile(join(remote, name));
			expect(bytes.equals(await readFile(join(local, name)))).toBe(true);
		}
		await writeFile(join(remote, ".env"), "canary");
		await expect(createClockRemoteImage(remote)).rejects.toMatchObject({
			code: "EEXIST",
		});
		expect(await readFile(join(remote, ".env"), "utf8")).toBe("canary");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}, 30000);
