import {
	type DashboardArm,
	type DashboardData,
	initialPaperAbcMonitor,
	paperAbcMonitorMachine,
	resolvePaperAbcDashboard,
} from "@dodash/models";
import { useEffect, useMemo, useRef, useState } from "react";
import { type ActorRefFrom, createActor } from "xstate";
import { Chart } from "./Chart.js";
import { Comparison } from "./Comparison.js";
import demo from "./demo.json";
import { date, time } from "./display.js";
import { labels, Monitor } from "./Monitor.js";

export function AbcDashboard({
	data = demo as DashboardData,
}: {
	data?: DashboardData;
}) {
	const actor = useRef<ActorRefFrom<typeof paperAbcMonitorMachine> | null>(
		null,
	);
	const [c, update] = useState(initialPaperAbcMonitor);
	useEffect(() => {
		const a = createActor(paperAbcMonitorMachine);
		actor.current = a;
		const sub = a.subscribe((s) => update(s.context));
		a.start();
		return () => {
			sub.unsubscribe();
			a.stop();
			actor.current = null;
		};
	}, []);
	const [point, inspect] = useState<number | null>(null);
	const [selected, highlight] = useState<DashboardArm>("C");
	const latest = useMemo(
		() => resolvePaperAbcDashboard({ ...data, cursor: c.cursor }),
		[data, c.cursor],
	);
	const result = useMemo(
		() =>
			point === null || point === c.cursor
				? latest
				: resolvePaperAbcDashboard({ ...data, cursor: point }),
		[data, point, latest, c.cursor],
	);
	const valid =
		latest.status === "READY" &&
		result.status === "READY" &&
		latest.view.closeAt === c.evidence.lastClose;
	const view = valid && c.comparable ? result.view : null;
	return (
		<>
			<header>
				<div>
					<strong className="brand">
						<svg width="27" height="25" viewBox="0 0 27 25" aria-hidden="true">
							<path
								d="M0 20V9h5v11zm9 0V3h5v17zm9 0V7h5v13z"
								fill="currentColor"
							/>
						</svg>
						DoDash
					</strong>
					<span>Simulation · données synthétiques</span>
				</div>
			</header>
			<main>
				<div className="intro">
					<h1>Comparatif A/B/C</h1>
					{valid && (
						<div className="stamp">
							<b className={c.severity}>{labels[c.code]}</b>
							{c.lastClose !== null && (
								<span>
									Clôture commune · {date(c.lastClose)} à {time(c.lastClose)}{" "}
									UTC
								</span>
							)}
						</div>
					)}
				</div>
				{!valid ? (
					<p role="alert">
						Données absentes, invalides ou désynchronisées. Comparaison
						indisponible.
					</p>
				) : (
					<div className="layout">
						<div className="reports">
							{view ? (
								<>
									{(view.stopped || c.status === "halted") && (
										<p className="notice">Historique arrêté · lecture seule</p>
									)}
									<Chart
										{...{ view, selected, highlight, inspect }}
										latest={c.cursor}
									/>
									<Comparison view={view} />
								</>
							) : (
								<section className="notice" role="alert">
									<h2>Comparaison suspendue</h2>
									<p>
										Les trois campagnes doivent partager la même clôture.
										{c.status === "halted"
											? "Réinitialisez la démo arrêtée."
											: "Utilisez « Rétablir » dans les alertes simulées."}
									</p>
								</section>
							)}
						</div>
						<Monitor
							context={c}
							send={(e) => {
								inspect(null);
								actor.current?.send(e);
							}}
						/>
					</div>
				)}
				<footer>
					DoDash · Démo {c.simulationId} · Aucun ordre réel. Les scénarios et
					leur historique restent dans cet onglet jusqu’au rechargement.
				</footer>
			</main>
		</>
	);
}
