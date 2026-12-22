import { createHash } from "node:crypto";
import { buildAutonomyPlan, validateAutonomyPlan } from "@dodash/models";
import { replayHandoffTrace } from "./paper-stop-handoff.mjs";

const reference =
	"8cc6a387691a455e24cf415a8c60569e27ff7057490d762820c2a52650d642be";
const key = ({ productId, slotAt }) => `${productId}:${slotAt}`;
export async function autonomySource(file) {
	const { report, attempts } = await replayHandoffTrace([file]);
	if (
		createHash("sha256")
			.update(`${JSON.stringify(report, null, 2)}\n`)
			.digest("hex") !== reference
	)
		throw Error("INVALID_WITNESS");
	const plan = buildAutonomyPlan(attempts);
	if (!validateAutonomyPlan(plan)) throw Error("INVALID_PLAN");
	const lost = attempts.filter((a) => a.receivedAt === null);
	if (lost.length !== 1) throw Error("INVALID_TRACE");
	const missing = plan.findIndex(
		(a) => a.kind === "L2" && key(a) === key(lost[0]),
	);
	if (missing < 0 || plan.length !== report.after.reads + report.decisions)
		throw Error("INVALID_TRACE");
	const cancelled = report.events.filter((event) => event.action === "CANCEL");
	return { head: report.head, plan, missing, reference, cancelled };
}
