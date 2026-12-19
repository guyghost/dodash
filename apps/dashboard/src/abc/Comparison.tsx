import type {
	DashboardArm,
	DashboardMetrics,
	DashboardPortfolio,
	DashboardProduct,
	DashboardView,
} from "@dodash/models";
import { type ReactNode, useState } from "react";
import { arms, gain, money, number, pct, sign, time } from "./display.js";

type Row<T> = [string, (v: T, a: DashboardArm) => ReactNode];
function Table<T>({
	title,
	get,
	rows,
}: {
	title: string;
	get: (arm: DashboardArm) => T;
	rows: Row<T>[];
}) {
	return (
		<div className="scroll">
			<table aria-label={title}>
				<thead>
					<tr>
						<th scope="col">{title}</th>
						{arms.map((a) => (
							<th key={a} scope="col" className={`arm-${a}`}>
								{a}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map(([label, cell]) => (
						<tr key={label}>
							<th scope="row">{label}</th>
							{arms.map((a) => (
								<td key={a}>{cell(get(a), a)}</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
const signed = (n: number) => <span className={sign(n)}>{gain(n)}</span>;
const costs: Row<DashboardMetrics>[] = [
	["Frais", (v) => money(v.fees)],
	[
		"Glissement",
		(v) => (v.slippage === null ? "Indisponible" : money(v.slippage)),
	],
	["Exécutions", (v) => v.fills],
	["Positions ouvertes", (v) => v.open],
	["Ordres en attente", (v) => v.pending],
	["Montant réservé", (v) => money(v.reservation)],
	["Refus de risque", (v) => v.rejected],
	["SHORT filtrés", (v) => v.omitted],
];
const performance: Row<DashboardPortfolio>[] = [
	["Capital", (v) => money(v.capital)],
	["PnL net", (v) => signed(v.pnl)],
	["Écart avec A", (v, a) => (a === "A" ? "Référence" : signed(v.deltaVsA))],
	["Rendement", (v) => pct(v.pnl / 40000)],
	["PnL réalisé", (v) => signed(v.realized)],
	["PnL latent", (v) => signed(v.unrealized)],
	["Drawdown maximal", (v) => pct(v.maxDrawdown)],
	[
		"Exposition brute",
		(v) =>
			money(
				v.products.reduce(
					(n, p) => n + Math.abs(p.positionQuantity) * p.price,
					0,
				),
			),
	],
	["Gagnantes / clôturées", (v) => `${v.wins} / ${v.closed}`],
	[
		"Taux de réussite",
		(v) => (v.winRate === null ? "— aucune clôture" : pct(v.winRate)),
	],
	[
		"Profit factor",
		(v) =>
			v.profitFactor === null
				? v.closed
					? "— aucune perte"
					: "— aucune clôture"
				: number(v.profitFactor),
	],
];
const details: Row<DashboardProduct>[] = [
	["PnL net", (v) => signed(v.pnl)],
	["Quantité signée", (v) => number(v.positionQuantity, 6)],
	["Prix de revient", (v) => (v.open ? `${number(v.averagePrice, 4)} $` : "—")],
	["Échéance UTC", (v) => (v.dueAt === null ? "—" : time(v.dueAt))],
	...costs,
];
export function Comparison({ view }: { view: DashboardView }) {
	const [filter, select] = useState("");
	const portfolio = (a: DashboardArm) => view.arms[a];
	const product = (a: DashboardArm) =>
		portfolio(a).products.find((p) => p.productId === filter)!;
	const metrics = (a: DashboardArm) => (filter ? product(a) : portfolio(a));
	const proposals = view.proposals.filter(
		(p) => !filter || p.productId === filter,
	);
	return (
		<>
			<section>
				<div className="heading">
					<h2>Performances</h2>
					<span>{time(view.closeAt)} UTC</span>
				</div>
				<Table title="Portefeuille" get={portfolio} rows={performance} />
				<Table title="Exécution" get={portfolio} rows={costs} />
				<p className="note">
					Capital initial : 40 000 $ par portefeuille. Les frais et le
					glissement sont déjà inclus dans le PnL net.
				</p>
			</section>
			<section>
				<div className="heading">
					<h2>Détail par actif</h2>
					<select
						aria-label="Actif"
						value={filter}
						onChange={(e) => select(e.target.value)}
					>
						<option value="">Tous les actifs</option>
						{view.arms.A.products.map((p) => (
							<option key={p.productId}>{p.productId}</option>
						))}
					</select>
				</div>
				{filter ? (
					<Table
						title={`${filter} · ${number(product("A").price, 4)} $`}
						get={product}
						rows={details}
					/>
				) : (
					<Table
						title="PnL net"
						get={portfolio}
						rows={view.arms.A.products.map<Row<DashboardPortfolio>>((p, i) => [
							p.productId,
							(v) => signed(v.products[i]!.pnl),
						])}
					/>
				)}
				<h3>Signaux par stratégie</h3>
				<p className="note">
					Achats / ventes / attentes / propositions filtrées. Un signal ne
					garantit pas une exécution.
				</p>
				<Table
					title="Stratégie"
					get={metrics}
					rows={metrics("A").strategies.map<Row<DashboardMetrics>>((s) => [
						s.strategyId,
						(v) => {
							const r = v.strategies.find((k) => k.strategyId === s.strategyId);
							return r
								? `${r.buy} / ${r.sell} / ${r.hold} / ${r.omitted}`
								: "—";
						},
					])}
				/>
				<details>
					<summary>Propositions SHORT filtrées ({proposals.length})</summary>
					{proposals.length === 0 ? (
						<p>Aucune proposition filtrée.</p>
					) : (
						<ul>
							{proposals.map((p) => (
								<li
									key={`${p.arm}-${p.productId}-${p.closeAt}-${p.strategyId}`}
								>
									{time(p.closeAt)} UTC · {p.arm} · {p.productId} ·{" "}
									{p.strategyId} · {number(p.quantity, 6)}
								</li>
							))}
						</ul>
					)}
				</details>
			</section>
		</>
	);
}
