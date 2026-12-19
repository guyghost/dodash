/** bun packages/backtest/scripts/holdout-schedule.ts tick | status | stop STUDY | reset STUDY | plist */
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runLocalStudy } from "./holdout-local.js";

function xml(value: string) {
	if (!isAbsolute(value) || /[\r\n\t]/.test(value)) throw new Error("PATH");
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

export function holdoutPlist(
	bun: string,
	script: string,
	prologDirectory: string,
) {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.dodash.holdout</string>
<key>ProgramArguments</key><array>
<string>${xml(bun)}</string>
<string>--no-env-file</string>
<string>${xml(script)}</string>
<string>tick</string>
</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(prologDirectory)}:/usr/bin:/bin</string></dict>
<key>RunAtLoad</key><true/>
<key>StartInterval</key><integer>300</integer>
</dict></plist>`;
}

// Les imports statiques exigent déjà le build du workspace. Aucun appel à launchctl.
async function generate() {
	if (!process.versions.bun) throw new Error("BUN");
	const script = fileURLToPath(import.meta.url);
	await access(process.execPath, constants.X_OK);
	await access(script, constants.R_OK);
	await access(homedir(), constants.W_OK | constants.X_OK);
	for (const dir of process.env.PATH?.split(":") ?? []) {
		if (!isAbsolute(dir)) continue;
		const swipl = join(dir, "swipl");
		if (
			!(await access(swipl, constants.X_OK).then(
				() => true,
				() => false,
			))
		)
			continue;
		execFileSync(swipl, ["--version"], { stdio: "ignore" });
		return holdoutPlist(process.execPath, script, dirname(swipl));
	}
	throw new Error("SWIPL");
}

export async function scheduleCommand(args: readonly string[]) {
	const [command, study] = args;
	if (args.length === 1 && command === "plist") return generate();
	if (args.length === 1 && (command === "status" || command === "tick")) {
		const event = command === "tick" ? "TICK" : "STATUS";
		return Promise.all([
			runLocalStudy("BREAKOUT", event),
			runLocalStudy("ABC", event),
		]);
	}
	if (
		args.length === 2 &&
		(command === "stop" || command === "reset") &&
		(study === "BREAKOUT" || study === "ABC")
	)
		return [await runLocalStudy(study, command === "stop" ? "STOP" : "RESET")];
	throw new Error("INPUT");
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	try {
		const result = await scheduleCommand(process.argv.slice(2));
		if (typeof result === "string") console.log(result);
		else {
			console.log(JSON.stringify(result));
			if (result.some(({ code }) => code === "FAILED" || code === "BUSY"))
				process.exitCode = 1;
		}
	} catch {
		console.error("FAILED");
		process.exitCode = 1;
	}
}
