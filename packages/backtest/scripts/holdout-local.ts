import {
	lstat,
	mkdir,
	readFile,
	realpath,
	rename,
	rmdir,
	writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
	isPaperHoldoutControl,
	type PaperHoldoutScheduleEffects,
	type PaperHoldoutScheduleInput,
	type PaperHoldoutScheduleResult,
	type PaperHoldoutStudy,
	resolvePaperHoldoutSchedule,
	runPaperHoldoutSchedule,
} from "@dodash/models";
import {
	captureAbcHoldout,
	loadAbcHoldoutFixture,
	loadAbcHoldoutInput,
} from "./abc-holdout-input.js";
import { captureHoldout, loadHoldoutInput } from "./breakout-holdout-input.js";
import { CaptureConflict, SourceUnavailable } from "./holdout-archive.js";

const initial = { state: "WAITING", sha256: null } as const;
const names = {
	BREAKOUT: "dodash-holdout-20270105",
	ABC: "dodash-abc-20270122",
};
type Simulation = { root: string; fetcher: typeof fetch };
type Command = PaperHoldoutScheduleInput["event"] | "STATUS";
type Journal = PaperHoldoutScheduleResult & {
	study: PaperHoldoutStudy;
	at: number | null;
};

// Aucun chemin ni transport substituable par la CLI. Les tests P1.1b n’ont pas de marqueur.
async function homeFor(simulation?: Simulation) {
	const home = await realpath(homedir());
	if (!simulation) return home;
	const root = await realpath(simulation.root);
	if (
		typeof simulation.fetcher !== "function" ||
		simulation.fetcher === globalThis.fetch ||
		root === home ||
		dirname(root) !== (await realpath(tmpdir())) ||
		!basename(root).startsWith("dodash-schedule-")
	)
		throw new Error("INPUT");
	return root;
}

async function statIfPresent(path: string) {
	return lstat(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
}

function effects(
	study: PaperHoldoutStudy,
	path: string,
	simulation?: Simulation,
): PaperHoldoutScheduleEffects {
	const load =
		study === "BREAKOUT"
			? loadHoldoutInput
			: simulation
				? loadAbcHoldoutFixture
				: loadAbcHoldoutInput;
	const capture = study === "BREAKOUT" ? captureHoldout : captureAbcHoldout;
	function beforeRequest() {
		const code = resolvePaperHoldoutSchedule({
			study,
			now: Date.now(),
			control: initial,
			archive: { type: "ARCHIVE_ABSENT" },
		});
		if (code !== "CAPTURE") throw new SourceUnavailable("WINDOW");
	}
	return {
		now: Date.now,
		async inspect() {
			try {
				const info = await statIfPresent(path);
				if (!info) return { type: "ARCHIVE_ABSENT" };
				if (!info.isDirectory()) return { type: "ARCHIVE_INVALID" };
				const run = await load(path);
				return { type: "ARCHIVE_VALID", sha256: run.datasetHash };
			} catch {
				return { type: "IO_FAILED" };
			}
		},
		async capture() {
			try {
				await capture(
					path,
					simulation?.fetcher ?? globalThis.fetch,
					beforeRequest,
				);
				return "CAPTURE_WRITTEN";
			} catch (error) {
				if (error instanceof CaptureConflict) return "CAPTURE_CONFLICT";
				if (error instanceof SourceUnavailable) return "SOURCE_UNAVAILABLE";
				return "IO_FAILED";
			}
		},
	};
}

// Un seul enregistrement atomique par étude : contrôle durable et dernier réveil UTC.
async function readJournal(
	path: string,
	study: PaperHoldoutStudy,
): Promise<Journal | undefined> {
	const info = await statIfPresent(path);
	if (!info) return;
	if (!info.isFile() || info.size > 1024) throw new Error("CONTROL");
	const raw = await readFile(path, "utf8");
	const { study: id, at, code, control } = JSON.parse(raw);
	if (
		id !== study ||
		!(Number.isSafeInteger(at) || (at === null && code === "FAILED")) ||
		!isPaperHoldoutControl(control) ||
		(code === "SOURCE_UNAVAILABLE"
			? control.state !== "WAITING"
			: code !== control.state)
	)
		throw new Error("CONTROL");
	const record = {
		study,
		at,
		code,
		control: { state: control.state, sha256: control.sha256 },
	};
	if (raw !== `${JSON.stringify(record)}\n`) throw new Error("CONTROL");
	return record;
}

async function locked(
	study: PaperHoldoutStudy,
	command: Command,
	simulation?: Simulation,
) {
	if (study !== "BREAKOUT" && study !== "ABC") throw new Error("INPUT");
	const home = await homeFor(simulation);
	const folder = join(home, ".dodash-holdout");
	await mkdir(folder, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "EEXIST") throw error;
	});
	if (!(await lstat(folder)).isDirectory()) throw new Error("CONTROL");
	const lock = join(folder, `${study}.lock`);
	try {
		await mkdir(lock, { mode: 0o700 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST")
			return { study, code: "BUSY" } as const;
		throw error;
	}
	try {
		const file = join(folder, `${study}.json`);
		const previous = await readJournal(file, study);
		if (command === "STATUS")
			return (
				previous ?? ({ study, code: "WAITING", control: initial } as const)
			);
		const { code, control } = await runPaperHoldoutSchedule(
			{ study, event: command, control: previous?.control ?? initial },
			effects(study, join(home, names[study]), simulation),
		);
		const now = Date.now();
		const record = {
			study,
			at: Number.isSafeInteger(now) ? now : null,
			code,
			control: { state: control.state, sha256: control.sha256 },
		};
		const pending = join(lock, "pending.json");
		await writeFile(pending, `${JSON.stringify(record)}\n`, {
			flag: "wx",
			mode: 0o600,
		});
		await rename(pending, file);
		return record;
	} finally {
		// Si une écriture est interrompue, le verrou non vide exige une inspection manuelle.
		await rmdir(lock);
	}
}

export async function runLocalStudy(
	study: PaperHoldoutStudy,
	command: Command,
	simulation?: Simulation,
) {
	try {
		return await locked(study, command, simulation);
	} catch {
		return { study, code: "FAILED" } as const;
	}
}
