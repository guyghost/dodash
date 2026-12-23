import type {
	PaperStopRestoreEvent,
	PaperStopRestoreProof,
} from "./paper-stop-restore.types.js";

const flat = {
	"BTC-USD": null,
	"ETH-USD": null,
	"SOL-USD": null,
	"XRP-USD": null,
};
const runtime = {
	scenario: "P2.1k",
	node: "v22.23.3",
	platform: "linux",
	arch: "x64",
} as const;
export const first = {
	...runtime,
	bootId: "41356a37-e829-48cd-a33b-8c3054f96ef7",
	revision: 12,
	steps: 12,
	parent: null,
	snapshotHash:
		"5f1370f933260f48fe8d6ff1a49cdde748895f8773ce02967d56772dd9fb3b5f",
	snapshotBytes: 196039,
	positions: {
		...flat,
		"SOL-USD": {
			side: "LONG",
			quantity: 5.183766069736804,
			enteredAt: Date.UTC(2026, 11, 23, 12),
			stop: 165.1895926307038,
		},
	},
	fingerprint:
		"7284aa9686519a1b1a1d15b4c24b8e2f544b187153b2aabc019bd531a4f7c021",
	elapsedMs: 101.25,
} satisfies PaperStopRestoreProof;
export const second = {
	...runtime,
	bootId: "a6d8d27d-74ff-479a-8419-a930bc74f662",
	revision: 13,
	steps: 1,
	parent: first.snapshotHash,
	snapshotHash:
		"ff88de28fca03d57ed9f670626ee474e3c389c5036a44b847bc27c76e1aa0c83",
	snapshotBytes: 195821,
	positions: flat,
	fingerprint:
		"24f03e60c4e15c94cedec4932919617cfd925d2c4988b74f9383d10e7601a7f6",
	elapsedMs: 15.5,
} satisfies PaperStopRestoreProof;
export const events = [
	{ type: "RESERVE_12", now: 1 },
	{ type: "SAVE_12", now: 200, proof: first },
	{ type: "STOPPED_12", now: 201 },
	{ type: "RESERVE_13", now: 600000 },
	{ type: "SAVE_13", now: 600050, proof: second },
	{ type: "STOPPED_13", now: 600051 },
] as const satisfies readonly PaperStopRestoreEvent[];
