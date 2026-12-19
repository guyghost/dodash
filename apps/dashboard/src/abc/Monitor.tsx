import {
	canSimulate,
	type PaperAbcMonitorContext,
	type PaperAbcMonitorEvent,
} from "@dodash/models";
import { time } from "./display.js";
export const labels = {
	HEALTHY: "Synchronisées",
	WAITING: "En attente",
	LATE: "Retard de collecte",
	LAG_LIMIT: "Retard critique",
	UNSYNCHRONIZED: "Désynchronisation",
	HALTED: "Simulation arrêtée",
	INVALID_EVIDENCE: "Données invalides",
	ENDED: "Simulation terminée",
};
const descriptions = {
	HEALTHY: "Les trois portefeuilles partagent la même clôture.",
	WAITING: "La prochaine clôture n’est pas encore disponible.",
	LATE: "Une clôture manque. Les derniers chiffres communs restent visibles.",
	LAG_LIMIT:
		"Le seuil de 15 min est atteint. Aucun arrêt automatique n’est simulé.",
	UNSYNCHRONIZED:
		"Les clôtures divergent. Comparaison suspendue jusqu’au rétablissement.",
	HALTED: "Les livres sont figés. Réinitialisez la démo pour recommencer.",
	INVALID_EVIDENCE: "Les données ne peuvent pas être vérifiées.",
	ENDED: "La dernière clôture a été traitée.",
};
const action = {
	OPENED: "Ouverture",
	ESCALATED: "Escalade",
	REPLACED: "Remplacement",
	RESOLVED: "Résolution",
	RESET: "Réinitialisation",
	RESTARTED: "Nouvelle démo",
};
const buttons = [
	["SIMULATE_DELAY", "Retard 5 min"],
	["SIMULATE_MISSED_WAKE", "Retard 15 min"],
	["SIMULATE_DESYNC", "Désynchroniser"],
	["SIMULATE_STOP", "Simuler l’arrêt"],
] as const;
export function Monitor({
	context: c,
	send,
}: {
	context: PaperAbcMonitorContext;
	send: (e: PaperAbcMonitorEvent) => void;
}) {
	// Plusieurs incidents distincts peuvent survenir à la même minute simulée.
	const occurrences = new Map<string, number>();
	const history = c.history.map((e) => {
		const id = `${e.simulationId}:${e.at}:${e.type}:${e.code}:${e.key}`;
		const n = (occurrences.get(id) ?? 0) + 1;
		occurrences.set(id, n);
		return { e, id: `${id}:${n}` };
	});
	const restart = c.status === "ended" ? "RESTART_DEMO" : "RESET_DEMO";
	return (
		<aside aria-label="Simulateur d’alertes">
			<div className="heading">
				<h2>Alertes simulées</h2>
				<span>Aucun envoi</span>
			</div>
			<div className={`health ${c.severity}`} role="status" aria-atomic="true">
				<strong>
					<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
						<path
							d={
								c.severity === "info"
									? "M2 12h5l3-8 4 16 3-8h5"
									: "M12 3 2 21h20ZM12 9v5m0 3v1"
							}
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinejoin="round"
						/>
					</svg>
					{labels[c.code]}
				</strong>
				<p>{descriptions[c.code]}</p>
			</div>
			<dl className="clocks">
				<div>
					<dt>Heure simulée</dt>
					<dd>{time(c.now)} UTC</dd>
				</div>
				<div>
					<dt>Clôture commune</dt>
					<dd>{c.lastClose === null ? "—" : `${time(c.lastClose)} UTC`}</dd>
				</div>
				<div>
					<dt>Retard</dt>
					<dd>{Math.floor(c.delayMs / 60000)} min</dd>
				</div>
			</dl>
			<div className="scenarios">
				{buttons.map(([type, label]) => (
					<button
						type="button"
						key={type}
						disabled={!canSimulate(c, type)}
						onClick={() => send({ type })}
					>
						{label}
					</button>
				))}
				<button
					type="button"
					className="restore"
					disabled={!canSimulate(c, "RESTORE_SYNC")}
					onClick={() => send({ type: "RESTORE_SYNC" })}
				>
					Rétablir
				</button>
				<button type="button" onClick={() => send({ type: restart })}>
					{restart === "RESET_DEMO" ? "Réinitialiser la démo" : "Nouvelle démo"}
				</button>
			</div>
			<h3>Journal des alertes</h3>
			{c.history.length === 0 ? (
				<p className="note">
					Aucun incident. Sélectionnez un scénario pour le tester.
				</p>
			) : (
				<ol className="history">
					{history.reverse().map(({ e, id }) => (
						<li key={id}>
							<time>{time(e.at)}</time>
							<span>
								{action[e.type]} · {labels[e.code]}
							</span>
						</li>
					))}
				</ol>
			)}
		</aside>
	);
}
