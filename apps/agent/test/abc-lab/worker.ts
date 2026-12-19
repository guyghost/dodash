import { DurableObject } from "cloudflare:workers";
import { authorized } from "../paper-lab/access.js";
import { AbcJournal, type JournalStorage } from "./journal.js";
import { runAbcProbe } from "./probe.js";

interface Env {
	LAB: DurableObjectNamespace<AbcLab>;
	VERSION: { id: string };
	LAB_ACCESS?: string;
}

// No retained application state: even successive RPCs on a hot DO must restore the books.
export class AbcLab extends DurableObject<Env> {
	private busy = false;
	async verify() {
		const version = this.env.VERSION.id;
		if (!this.ctx.id.equals(this.env.LAB.idFromName(version)) || this.busy)
			throw Error("UNAVAILABLE");
		this.busy = true;
		try {
			const storage = this.ctx.storage;
			let rowsRead = 0,
				rowsWritten = 0;
			const measured: JournalStorage = {
				transactionSync: (operation) => storage.transactionSync(operation),
				sql: {
					exec: (statement, ...bindings) => ({
						toArray: () => {
							const cursor = storage.sql.exec(statement, ...bindings);
							const rows = cursor.toArray();
							rowsRead += cursor.rowsRead;
							rowsWritten += cursor.rowsWritten;
							return rows;
						},
					}),
				},
			};
			const result = await runAbcProbe(new AbcJournal(measured));
			return {
				version,
				...result,
				rowsRead,
				rowsWritten,
				databaseBytes: storage.sql.databaseSize,
			};
		} finally {
			this.busy = false;
		}
	}
}

export default {
	async fetch(request: Request, env: Env) {
		if (!(await authorized(request, env.LAB_ACCESS, Date.now())))
			return new Response(null, { status: 403 });
		try {
			const output = await env.LAB.getByName(env.VERSION.id).verify();
			if (output.version !== env.VERSION.id) throw Error("VERSION");
			return Response.json(
				{ status: "SIMULATION_ONLY", ...output },
				{ headers: { "cache-control": "no-store" } },
			);
		} catch {
			return Response.json({ status: "VERIFICATION_FAILED" }, { status: 500 });
		}
	},
};
