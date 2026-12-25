# Revue — Reprise de C sur bougies publiques et contrôle des carnets (2026-12-25)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de l’accord humain. Essai public distinct, seulement sur autorisation explicite.

- Le [protocole](paper-stop-market-replay.md) sépare les transitions pures des effets réseau et du calcul. Les douze pas sont reconstruits après coup, pas observés pendant une heure. Le contrôle 11 → 12 et le rejeu complet ne dépendent pas de prix de référence synthétiques.
- La lecture diagnostique de chaque carnet est un nouveau contrat isolé. Elle ne modifie pas l’abstention des anciens collecteurs et ne crée aucune position. En l’absence de protection, ne pas qualifier cette mesure de test de stop.
- Budget fixe, réservations préalables, date bornée, pas de réessai. Un refus réseau ou un lot incomplet est rapporté comme tel. La parité du moteur ne valide pas une couverture L2 incomplète.
- Les données du 25 ou 26 décembre recouvrent la période de validation prospective. N’exposer ni performance ni comparaison de stratégie. Aucune lecture des archives réservées. Les contrôles d’égalité se font localement sans afficher les montants.
- Le cas d’une vente anticipée à prix libre et la reprise qui en découle ne sont pas couverts par la garde ordinaire. Ne pas élargir les exceptions P2.1n/r pour les faire accepter. Pas de service distant ni campagne continue.
