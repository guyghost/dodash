# P2.0j — Confluence EMA et breakout après filtrage

Statut : normatif (2026-12-20). Comparaison historique locale.

## Constat

Sur les 19 196 observations de C, 108 croisements EMA et cassures bruts simultanés de même sens, dont 103 à plat. La [politique](paper-signal-policy.md) écarte les deux sur 93 décisions. Six ordres ont deux contributeurs (cinq remplis, +27,18 USD ; un expiré). Sur quatre autres, l’EMA reste seule (−4,22 USD) : trois cassures rejetées sous ADX 18 et une pour mauvaise position de clôture. Le seuil EMA 22 compte les confirmations **brutes** ; les trois premières EMA y échappent, mais ne perdent ensemble que 0,49 USD. Le résultat d’un retrait comptable ne prédit pas le rejeu complet.

## Résolution pure

`resolvePaperConfluence(mode, adx, raw, kept) → KEEP | OMIT | INVALID`, uniquement au retour de `filterPaperEntrySignals` à plat, avant dimensionnement MAX, dans un banc Vitest isolé. `raw` et `kept` : signaux avant et après la politique ordinaire, identifiés par stratégie et sens. Ignorer les HOLD. Une confirmation exige EMA et breakout du même sens, jamais un RSI ou un signal opposé. Quatre modes fermés indépendants :

- `C` : inchangé, y compris le veto SHORT breakout seul et le suivi ATR.
- `ADX_AFTER` : omettre l’entrée lorsque l’EMA reste seule dans son sens après filtrage et ADX < 22. Réutiliser le seuil existant, sans autre réglage.
- `REQUIRE_SURVIVOR` : omettre lorsque l’EMA retenue a reçu un breakout brut concordant qui n’a pas survécu. Ne pas toucher à une EMA sans cette confirmation brute.
- `DUAL_ONLY` : n’autoriser que les entrées avec EMA et breakout concordants après filtrage. Borne descriptive, sans redéployer le capital inutilisé.

`ENTRY_FILTERED` : pas de signal actif → `KEEP`. `OMIT` renvoie une liste vide pour la décision entière, sans réallouer à un signal opposé. Si les signaux retenus actifs sont de sens concurrents, conserver le calcul MAX ordinaire pour C ; pour les variantes, refuser le rapport plutôt que présumer le sens gagnant. Mode, ADX, identités, sens, doublons ou sous-ensemble invalides → `INVALID`. `REPLAY_COMPLETED` : abandon sur divergence ou contrôle invalide, sinon rapport local explicite sans écrasement. Pas de nouvelle machine ; `failed` et `halted` exigent toujours `RESET` humain.

## Invariants

1. Aucun signal rejeté réintroduit, aucune confiance ou taille modifiée. Pas de filtre sur position ouverte, règlement, sortie, stop ou `PRIOR_STOP`. Aucun accès futur pour décider.
2. Quatre poches de 10 000 USD, mêmes frais, glissement et limites que C. Recalcul complet des positions et risques. Aucun bras combiné, aucun changement du moteur, des configurations déployables ni des bancs figés. Aucune période prospective, réseau ou activation.
3. Distinguer coïncidence brute, admissibilité à plat, signaux après politique, intention, exécution et résultat. Le nombre de contributeurs ne multiplie pas le notionnel MAX. Éviter toute généralisation à partir de cinq gains.

## Vérification requise

- V1 : matrice des modes, sens, seuil 22, HOLD, signaux opposés, rejets, données incohérentes et absence de mutation.
- V2 : reproduire les 108 cas et les motifs de rejet avant allocation sur le miroir historique C. Deux passes agent et miroir par bras, 19 196 lignes concordantes, empreintes et omissions répétées, C identique à P2.0b, sources inchangées avant/après. Vérifier les contributeurs des remplissages et les omissions effectives.
- V3 : comparer entrées communes, perdues et nouvelles, net, frais, volumes, exposition, baisse maximale, +4 pb par exécution, écart hors meilleure date commune, concentrations et limites des effectifs.
