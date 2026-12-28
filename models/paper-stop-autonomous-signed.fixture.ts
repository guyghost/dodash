import {
	cycle,
	finish,
	flat,
	hash,
	l2,
	open,
	quote,
	reconcile,
} from "./paper-stop-autonomous.fixture.js";
import {
	initialPaperStopAutonomous,
	type PaperStopAutonomousState,
	resolvePaperStopAutonomous as step,
} from "./paper-stop-autonomous.js";
import { autonomousSharedProfile } from "./paper-stop-autonomous-egress.js";
import {
	path,
	dossier as sample,
} from "./paper-stop-autonomous-release.fixture.js";
import {
	initialPaperStopAutonomousRelease,
	resolvePaperStopAutonomousRelease as releaseStep,
} from "./paper-stop-autonomous-release.js";
import { STOP_DAY } from "./paper-stop-day.js";
export const now = STOP_DAY.startAt - 1000;
const manifest = { ...sample.manifest, watchUntil: now + 300000 };
const evidence = { ...sample.evidence, candidate: JSON.stringify(manifest) };
export const dossier = { ...sample, manifest, evidence };
const before = path
	.slice(0, -1)
	.reduce(releaseStep, initialPaperStopAutonomousRelease());
export const release = releaseStep(before, {
	type: "INSPECT",
	now,
	generation: 1,
	proof: dossier,
});
const allocation = {
	...autonomousSharedProfile,
	verified: true,
	costsKnown: true,
	transportHash: hash(100),
	validFrom: now,
	leaseUntil: manifest.leaseUntil,
	validUntil: manifest.leaseUntil,
} as const;
export const inspected = {
	type: "INSPECTED",
	now,
	release,
	dossier,
	allocation,
} as const;
export const armed = step(initialPaperStopAutonomous(), {
	type: "ARM",
	authenticated: true,
	now,
	manifest,
	evidence,
});
function proof(state: PaperStopAutonomousState, seq: number) {
	return {
		now: state.lastAt,
		confirmed: true,
		head: { seq, owner: state.owner ?? "", root: hash(seq), state },
	} as const;
}
export const confirmed = { type: "CONFIRMED", ...proof(armed, 1) } as const;
const events = [] as Parameters<typeof step>[1][];
let day = cycle(armed, open(), events);
const reserved = step(day, l2(day));
day = step(reserved, quote(reserved.inFlight[0]!, true));
const transfer = step(day, {
	type: "RECOVER",
	now: day.lastAt + 1,
	owner: "replacement",
	verified: true,
});
export const recovered = {
	type: "RECOVERED",
	...proof(transfer, events.length + 4),
} as const;
for (let i = 1; i < STOP_DAY.count; i++) day = cycle(day, flat, events);
const verifying = step(day, finish(day));
export const finished = {
	type: "FINISHED",
	...proof(verifying, events.length + 4),
} as const;
export const closed = {
	type: "CLOSED",
	alarm: null,
	closed: true,
	...proof(step(verifying, reconcile(verifying)), events.length + 5),
} as const;
