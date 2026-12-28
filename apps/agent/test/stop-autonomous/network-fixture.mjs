import { STOP_DAY } from "@dodash/models";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";

// DAY-shaped protocol data, not a signed packet. The economic runtime and all
// its persistent events keep the separate SIM-PAPER-C-DAY-v1 identity.
export function syntheticNetwork(skewMs = 0) {
	const target = {
		run: "PAPER-C-20270131-v1",
		hash: digest("synthetic-manifest"),
		configHash: digest("synthetic-config"),
		workerVersion: "12345678-1234-4234-8234-123456789abc",
		leaseUntil: STOP_DAY.endAt + 350000,
		costLimit: 10,
	};
	const proof = {
		...target,
		profile: "FIXED_COLLECTOR_V1",
		routeHash: digest("synthetic-route"),
		collectorHash: digest("synthetic-collector"),
		ipv4Hash: digest("synthetic-address"),
		transportHash: digest("synthetic-transport"),
		exclusive: true,
		fallback: false,
		otherUsers: 0,
		unitsPerMinute: 192,
		otherUnitsPerMinute: 0,
		capacityPerMinute: 1200,
		validFrom: STOP_DAY.startAt - 1,
		validUntil: target.leaseUntil,
		totalCost: 1,
		skewMs,
	};
	const observation = { ...proof };
	return {
		target,
		proof,
		observe: () => ({ ...observation }),
		link: (command, accept) => accept(command),
	};
}
