# Revue — Publication après réception des bougies et calcul effectif de C (2026-12-22)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [protocole](paper-stop-publication.md).

- Les deux témoins sont terminaux : leur analyse exige des fonctions pures de chronologie, pas une nouvelle machine de trading. Les mesures et lectures restent dans la coquille. Le rejeu doit refuser un témoin divergent avant d’en tirer un bilan.
- Les révisions exposées sont définies avant le chronométrage. L’initialisation de chaque séquence repose sur un livre antérieur vérifié ; pas d’indicateur de la révision à venir. Les cycles non chronométrés ne peuvent créer de protection.
- Une ancienne protection peut encore être connue alors que C vient économiquement de sortir. Distinguer explicitement ces instants et ne jamais compter une demande annulée comme effectuée. L’absence de prix observés interdit un calcul de gain.
- Le résultat de la mesure dépend de la machine. Rejouer les temps enregistrés teste la détermination du diagnostic, pas la reproductibilité de la vitesse ni la disponibilité sur cible. Le transport réel, les publications durables et le lancement restent hors périmètre.
