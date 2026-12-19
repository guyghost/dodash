import type { DashboardArm, DashboardView } from "@dodash/models";
import { arms, gain, money, names, number, time } from "./display.js";

type Props = {
	view: DashboardView;
	selected: DashboardArm;
	highlight: (arm: DashboardArm) => void;
	latest: number;
	inspect: (close: number) => void;
};
const colors = { A: "var(--a)", B: "var(--b)", C: "var(--c)" };
const dash = { A: undefined, B: "9 4", C: "2 4" };

export function Chart({ view, selected, highlight, latest, inspect }: Props) {
	const series = [
		{ closeAt: view.curve[0]!.closeAt - 300000, A: 40000, B: 40000, C: 40000 },
		...view.curve,
	];
	const values = series.flatMap((p) => arms.map((a) => p[a]));
	const min = Math.min(...values),
		max = Math.max(...values);
	const step = Math.max(
		0.01,
		10 ** Math.floor(Math.log10(Math.max(0.01, (max - min) / 4))),
	);
	const low = Math.floor(min / step) * step - step,
		high = Math.ceil(max / step) * step + step;
	const y = (v: number) => 6 + (208 * (high - v)) / (high - low);
	const x = (i: number) => (i * 800) / view.cursor;
	const ticks = Array.from(
		{ length: 5 },
		(_, i) => high - (i * (high - low)) / 4,
	);
	const last = series.at(-1)!;
	const labels = Array.from(
		new Set([0, 1, 2, 3, 4].map((i) => Math.round((view.cursor * i) / 4))),
	);
	return (
		<section className="chart" aria-label="Évolution du capital">
			<div className="heading">
				<h2>Évolution du capital</h2>
				<span>USD · 5 min</span>
			</div>
			<div className="legend">
				{arms.map((arm) => (
					<button
						type="button"
						key={arm}
						className={`arm-${arm}`}
						onClick={() => highlight(arm)}
						aria-pressed={arm === selected}
					>
						<span>
							<svg width="23" height="9" aria-hidden="true">
								<path
									d="M1 4H22"
									stroke={colors[arm]}
									strokeDasharray={dash[arm]}
									strokeWidth="2.6"
									strokeLinecap="round"
								/>
							</svg>
							<b>{arm}</b> {names[arm]}
						</span>
						<strong>{money(last[arm])}</strong>
						<small>{gain(view.arms[arm].pnl)}</small>
					</button>
				))}
			</div>
			<div className="plot">
				<div className="axis">
					{ticks.map((v) => (
						<span key={v}>{number(v, high - low < 4 ? 2 : 1)}</span>
					))}
				</div>
				<svg
					role="img"
					aria-label={`Capital de ${time(series[0]!.closeAt)} à ${time(last.closeAt)} UTC. Valeurs détaillées dans le tableau comparatif.`}
					viewBox="0 0 800 220"
					preserveAspectRatio="none"
				>
					<title>Capital simulé des trois portefeuilles en dollars</title>
					{ticks.map((v) => (
						<path key={v} d={`M0 ${y(v)}h800`} className="gridline" />
					))}
					{labels.map((i) => (
						<path
							key={i}
							d={`M${x(i)} 6v208`}
							className="gridline"
							strokeDasharray="3 6"
						/>
					))}
					<path
						d={`M0 ${y(40000)}h800`}
						className="baseline"
						strokeDasharray="4 5"
					/>
					{[...arms.filter((a) => a !== selected), selected].map((a) => (
						<path
							key={a}
							d={series
								.map((p, i) => `${i ? "L" : "M"}${x(i)} ${y(p[a])}`)
								.join(" ")}
							stroke={colors[a]}
							strokeWidth={a === selected ? 2.8 : 2}
							strokeDasharray={dash[a]}
							fill="none"
							strokeLinejoin="round"
							strokeLinecap="round"
							vectorEffect="non-scaling-stroke"
						/>
					))}
				</svg>
				<div className="times">
					{labels.map((i) => (
						<span key={i}>{time(series[i]!.closeAt)}</span>
					))}
				</div>
			</div>
			{view.coincidentBC && (
				<p className="note">B et C se superposent sur cette période.</p>
			)}
			<div className="scrub">
				<label htmlFor="abc-close">
					Clôture <b>{time(view.closeAt)} UTC</b>
				</label>
				<input
					id="abc-close"
					type="range"
					min={1}
					max={latest}
					value={view.cursor}
					aria-valuetext={`${time(view.closeAt)} UTC`}
					onChange={(e) => inspect(e.currentTarget.valueAsNumber)}
				/>
				<button
					type="button"
					disabled={view.cursor === latest}
					onClick={() => inspect(latest)}
				>
					Dernière
				</button>
			</div>
		</section>
	);
}
