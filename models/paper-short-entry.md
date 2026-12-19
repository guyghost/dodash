# P1.5c/d — Comparaison des entrées SHORT dans le banc de test A0

Statut : normatif (2026-12-19). Diagnostic hors ligne exclusivement. [Constat P1.5b](../docs/analysis/paper-direction-2026-12-19.md) · [Politique paper](paper-signal-policy.md).

## Constat

82 SHORT : −19,00 USD dont −27,06 sur breakout seul. Le résultat comptable des 80 LONG ne simule pas les occasions ultérieures. Comparer les trois configurations demandées sans modifier de décision du système déployable.

## Résolution pure

`resolvePaperShortEntry(mode, positionQuantity, order) → KEEP | OMIT_SHORT`. Dans le test uniquement, observer l’intention nette de l’allocateur réel, après filtrage et dimensionnement, avant le risque. `OFF` conserve tout. À plat, `LONG_ONLY` omet chaque SELL ; `NO_SOLO_BREAKOUT_SHORT` omet uniquement les SELL dont le seul contributeur est breakout. Une confluence est conservée. Ne pas recalculer une intention inverse à partir des signaux minoritaires.

`ALLOCATION_COMPLETED` suit le chemin `NO_ACTION` existant si l’unique proposition est omise, sinon chemin ordinaire. Aucune transition ajoutée ; `PRIOR_STOP` reste prioritaire ; `failed` et `halted` exigent toujours `RESET`. Aucun effet hors lecture de l’archive et rapport local explicitement demandé. Aucune modification de configuration publique, machine, exécution réelle, réseau ou campagne.

## Invariants

1. Aucune intervention sur une position ouverte, un BUY, un règlement ou une protection. Conserver les options de dimensionnement et de marge A0, y compris `allowShort` et combinaison MAX.
2. Quatre poches de 10 000 USD, mêmes données du 15 décembre, coûts et risques. Aucun accès à P1.1b, aucune sélection par actif. Deux moteurs indépendants et deux passes par bras.
3. Compter les propositions omises séparément des exécutions. Comparer entrées LONG communes, absentes et nouvelles par produit et instant d’exécution ; publier net, frais, recul maximal, exposition et résultat par direction. Aucune promotion.

## Vérification requise

- V1 : matrice à plat/position, BUY/SELL, breakout, EMA, confluence, témoin.
- V2 : A0 identique à P1.1, 19 196 observations MATCH par bras, répétition des traces et des omissions, aucune entrée interdite exécutée, rapprochement des positions au net.
- V3 : identité des sources avant/après, archive et configuration figées, comparaison des occasions LONG et synthèse par actif.

## Amendement 2026-12-19 — P1.5e, composition hors ligne

Le [filtre ciblé](../docs/analysis/paper-short-entry-2026-12-19.md) a rapporté 97,00 USD. Comparer ce seul témoin à la même configuration avec [NET_AT_CLOSE](paper-break-even.md) inchangé. `ALLOCATION_COMPLETED` et `PROTECTION_CARRIED` restent indépendants, sans nouvelle transition. Aucun autre changement. Sur les seules lignes du témoin, observer à 15 minutes exactes depuis le fill les positions encore ouvertes sans ordre en attente : comparer liquidation MARKET théorique au broker et résultat final, sans injecter d’ordre ni modifier la suite. Distinguer les positions alors déficitaires et les récupérations.

- V4 : retrouver les empreintes et comptes P1.5d, vérifier parité, répétition, omissions et resserrements dans chaque moteur ; distinguer sortie modifiée, taille modifiée et occasion différente. Rapprocher les montants nets.
- V5 : exclure position déjà fermée, ordre en attente et autre échéance ; une observation par entrée, frais et glissement A0, somme des écarts sans assimilation à un rejeu temporel.

## Amendement 2026-12-19 — extension expérimentale

Autoriser le veto dans le seul moteur de simulation A/B/C sans interception Vitest. Aucun changement du runtime actif. Voir le [protocole](paper-abc-economic.md).
