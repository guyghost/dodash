import type {
	StopSettlementEvent,
	StopSettlementId,
} from "./paper-stop-settlement.types.js";

// Soldes des instantanés 15/16 et résultats indépendants du courtier paper P2.1q.
const flat = {
	positionQuantity: 0,
	averagePrice: 0,
	enteredAt: null,
	stop: null,
	openingEquity: 10000,
	exposure: 0,
};
const btc = {
	...flat,
	productId: "BTC-USD",
	cash: 10000,
	mark: 80000,
	realizedPnl: 0,
	fees: 0,
	lastTradeAt: null,
	equity: 10000,
	dailyPnl: 0,
};
const sol = {
	...flat,
	productId: "SOL-USD",
	cash: 9994.135986128127,
	mark: 163.28125,
	realizedPnl: -5.8640138718725,
	fees: 0.5992514572960584,
	lastTradeAt: 1798027500030,
	equity: 9994.135986128127,
	dailyPnl: -5.864013871872885,
};
const live = {
	cash: 9272.621938966304,
	enteredAt: 1798028100000,
	realizedPnl: 0,
	fees: 0.07273053305006463,
	lastTradeAt: 1798028100000,
	openingEquity: 10000,
	equity: 9999.92726946695,
	dailyPnl: -0.0727305330492527,
	exposure: 727.3053305006463,
};
const eth = {
	...live,
	productId: "ETH-USD",
	positionQuantity: 0.30463050492173666,
	averagePrice: 2387.73875,
	stop: 2369.5250955847077,
	mark: 2387.5,
};
const xrp = {
	...live,
	productId: "XRP-USD",
	positionQuantity: 311.94163703985834,
	averagePrice: 2.331776123046875,
	stop: 2.313989351156941,
	mark: 2.33154296875,
};
const closedEth = {
	...flat,
	productId: "ETH-USD",
	cash: 9993.858603326202,
	equity: 9993.858603326202,
	fees: 0.5057323327458211,
	realizedPnl: -6.141396673797944,
	dailyPnl: -6.141396673798226,
	mark: 2387.5,
	lastTradeAt: 1798028400030,
};
const closedXrp = {
	...flat,
	productId: "XRP-USD",
	cash: 9993.710032835612,
	equity: 9993.710032835612,
	fees: 0.50564313693398,
	realizedPnl: -6.289967164387858,
	dailyPnl: -6.289967164388145,
	mark: 2.33154296875,
	lastTradeAt: 1798028400040,
};
const daily = {
	control: -6.00947493797139,
	eth: -12.078141078720364,
	xrp: -12.226711569310282,
	both: -18.295377710059256,
	shallow: -12.226711569310282,
};
export function settlementEvents(id: StopSettlementId) {
	const a = id === "both" || id === "eth",
		b = id === "both" || id === "xrp" || id === "shallow";
	const exits = [...(a ? [eth] : []), ...(b ? [xrp] : [])].map((p) => ({
		productId: p.productId,
		quantity: p.positionQuantity,
		side: "LONG" as const,
		enteredAt: p.enteredAt,
		stop: p.stop,
		revision: 15,
		generation: 1,
		slotAt: 1798028400000,
		bookAt: 1798028400005,
		receivedAt: p === eth ? 1798028400030 : 1798028400040,
		vwap: p === eth ? 2369 : 2.313,
	}));
	const fills = exits.map((e) => ({
		side: "SELL" as const,
		productId: e.productId,
		quantity: e.quantity,
		price: e.vwap,
		executedAt: e.receivedAt,
		fee: e.productId === "ETH-USD" ? 0.4330017996957565 : 0.4329126038839154,
	}));
	return [
		{
			type: "PREPARE",
			id,
			source: [btc, eth, sol, xrp],
			exits,
			hash15:
				"5e1c0e289fa2aed03e2be2cb4c00a9b36e092103170ae16b5a1a87f1de751af3",
			hash16:
				"8d2e79a0e59b45dc13725b8aa0fbceb0bc3d3767a4bb9ed15b868c3371676c2f",
		},
		{
			type: "SETTLE",
			balances: [btc, a ? closedEth : eth, sol, b ? closedXrp : xrp],
			fills,
		},
		{
			type: "CHECK_RISK",
			risk: {
				dailyPnl: daily[id],
				exposure: (2 - exits.length) * 727.3053305006463,
				under: id !== "shallow",
				over: false,
				loss: false,
			},
		},
	] as const satisfies readonly StopSettlementEvent[];
}
