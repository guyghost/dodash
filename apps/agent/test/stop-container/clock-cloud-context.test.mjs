import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const exec = promisify(execFile);
const generator = join(import.meta.dirname, "clock-cloud-context.mjs");
it("V2: isolated image runs native prefix, IPC C13 and fresh verification with an injected clock", async () => {
	const root = await mkdtemp(join(tmpdir(), "clock-context-")),
		image = join(root, "image");
	try {
		await exec(process.execPath, [generator, image]);
		const files = (await readdir(image)).sort();
		const docker = await readFile(join(image, "Dockerfile"), "utf8");
		expect(docker.trim().split("\n")).toEqual([
			"FROM node:22.23.3-bookworm-slim@sha256:3ed98443660ff48413b5af19ecefce3b9d50845a901a43420d47cc63a9fddbe9",
			"WORKDIR /app",
			`COPY --chmod=0444 ${files.filter((n) => n !== "Dockerfile").join(" ")} ./`,
			"USER node",
			"EXPOSE 8080",
			'ENTRYPOINT ["node", "--no-experimental-fetch", "server.mjs"]',
		]);
		for (const name of files) {
			if (name === "Dockerfile") continue;
			expect(name).toMatch(/^[\w-]+\.mjs$/);
			const source = await readFile(join(image, name), "utf8");
			expect(source).not.toMatch(
				/registerHooks|api\.hyperliquid\.xyz|sourceMappingURL|import\([^)]*\.ts['"]\)|clockSimulation/,
			);
		}
		// Keep the virtual timer outside the image. Only the detached modules supply C,
		// the SQLite journal, the offline verifier and the IPC worker.
		const driver = await readFile(
			join(
				import.meta.dirname,
				"../../scripts/paper-stop-market-clock-injected.mjs",
			),
			"utf8",
		);
		await writeFile(
			join(root, "injected.mjs"),
			driver
				.replace(
					"./paper-stop-market-relay-engine.mjs",
					"./image/paper-stop-market-relay-engine.mjs",
				)
				.replace("./paper-stop-market-relay-fixture.mjs", "./image/engine.mjs"),
		);
		await writeFile(
			join(root, "probe.mjs"),
			`
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {createClockCloudServer} from './image/server.mjs';
import {clockCandidateJob,computeMarketWindow,runInjectedMarketClock,windowCandles,T} from './image/engine.mjs';
import {clockSimulation} from './injected.mjs';
assert.equal(typeof createClockCloudServer,'function');assert.equal(globalThis.fetch,undefined);
mkdirSync('session',{mode:0o700});
await computeMarketWindow(T+60000,windowCandles(T+60000,12),'session');
const frames=[];
const proof=await runInjectedMarketClock('session',clockSimulation(),new AbortController().signal,async(kind,data)=>{
assert.ok(Buffer.byteLength(JSON.stringify(data))<2097152-512);
frames.push({kind,data});
});
assert.equal(proof.mode,'INJECTED');assert.equal(proof.state.code,'PASS');assert.equal(proof.state.relay.code,'MATCH');assert.equal(proof.state.observations,120);
assert.equal(frames.length,249);assert.equal(frames[0].kind,'PREFIX');
const events=frames.slice(1).map(f=>f.data.event),index=events.findIndex(e=>e.type==='BEGIN');
const job=clockCandidateJob(events.slice(0,index+1),frames[index+1].data.payload,process.hrtime.bigint());
try{assert.deepEqual((await job.done).step,events.find(e=>e.type==='RESULT').step)}finally{await job.cancel()}
`,
		);
		await exec(process.execPath, ["--no-experimental-fetch", "probe.mjs"], {
			cwd: root,
			env: {},
			timeout: 240000,
			maxBuffer: 16384,
		});
		await writeFile(join(image, ".env"), "canary");
		await expect(
			exec(process.execPath, [generator, image]),
		).rejects.toMatchObject({ stderr: expect.stringContaining("EEXIST") });
		expect(await readFile(join(image, ".env"), "utf8")).toBe("canary");
	} finally {
		await rm(root, { force: true, recursive: true });
	}
}, 260000);
