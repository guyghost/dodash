import { ABC_PROTOCOL, multiProductPortfolioMachine } from "@dodash/models";
import { createActor } from "xstate";
import { resolveParent } from "./settlement-passive.mjs";

const { products, portfolioRisk: limits } = ABC_PROTOCOL;

// A successful proposal mutates actor exposure. Rebuild the four reports for each probe.
function probe(rows, blocked, amount, loss = false) {
	const actor = createActor(multiProductPortfolioMachine, {
		input: { products, limits },
	}).start();
	try {
		actor.send({ type: "PORTFOLIO_STARTED" });
		for (const row of rows)
			actor.send({ type: "PRODUCT_EXPOSURE_REPORTED", ...row });
		if (loss) {
			// Replace only the final sorted report to reach exactly the consolidated boundary.
			const last = rows.at(-1),
				prefix = rows.slice(0, -1).reduce((s, r) => s + r.dailyPnl, 0);
			actor.send({
				type: "PRODUCT_EXPOSURE_REPORTED",
				...last,
				dailyPnl: -limits.maxDailyLoss - prefix,
			});
		}
		if (blocked)
			actor.send({ type: "KILL_SWITCH_ENGAGED", controlId: "P2.1q" });
		actor.send({
			type: "RISK_PROPOSED",
			productId: "SOL-USD",
			proposedGrossExposure: amount,
		});
		return actor.getSnapshot().context.lastDecision.approved;
	} finally {
		actor.stop();
	}
}
function reports(balances, reserved) {
	if (
		!Array.isArray(balances) ||
		balances.length !== products.length ||
		!Number.isFinite(reserved) ||
		reserved < 0
	)
		throw Error("INVALID_RISK");
	return products.map((productId) => {
		const p = balances.find((b) => b?.productId === productId);
		if (
			!p ||
			!Number.isFinite(p.dailyPnl) ||
			!Number.isFinite(p.mark) ||
			p.mark <= 0 ||
			!Number.isFinite(p.positionQuantity) ||
			p.positionQuantity < 0 ||
			!Number.isFinite(p.exposure) ||
			p.exposure !== Math.abs(p.positionQuantity) * p.mark ||
			((productId === "BTC-USD" || productId === "SOL-USD") &&
				p.positionQuantity !== 0)
		)
			throw Error("INVALID_RISK");
		return {
			productId,
			dailyPnl: p.dailyPnl,
			grossExposure: p.exposure + (productId === "BTC-USD" ? reserved : 0),
		};
	});
}
const gross = (rows) => rows.reduce((s, r) => s + r.grossExposure, 0);
export function checkSettlementRisk(balances, blocked, reserved = 0) {
	if (typeof blocked !== "boolean") throw Error("INVALID_RISK");
	const rows = reports(balances, reserved),
		exposure = gross(rows),
		dailyPnl = rows.reduce((s, r) => s + r.dailyPnl, 0);
	const room = limits.maxGrossExposure - exposure;
	if (!Number.isFinite(dailyPnl) || !(room > 1)) throw Error("INVALID_RISK");
	return {
		exposure,
		dailyPnl,
		under: probe(rows, blocked, room - 1),
		over: probe(rows, blocked, room + 1),
		loss: probe(rows, blocked, room - 1, true),
	};
}
export function passiveEvidence(variant, book, exits) {
	const proof = resolveParent(variant, book, exits);
	if (proof.decision !== "RETAIN") return proof;
	const balances = products.map((productId) => {
		const p = book.pockets[productId];
		return {
			productId,
			positionQuantity: p.portfolio.positionQuantity,
			mark: p.previousMark.price,
			dailyPnl: p.lastDailyPnl,
			exposure: book.exposure[productId],
		};
	});
	const headroom = compareHeadroom(balances, proof.reserved);
	if (!headroom.free || headroom.held) throw Error("INVALID_RESERVATION");
	return { ...proof, headroom };
}
function compareHeadroom(balances, reserved) {
	const free = reports(balances, 0),
		held = reports(balances, reserved);
	const proposal = limits.maxGrossExposure - gross(free) - reserved / 2;
	return {
		proposal,
		free: probe(free, false, proposal),
		held: probe(held, false, proposal),
	};
}
