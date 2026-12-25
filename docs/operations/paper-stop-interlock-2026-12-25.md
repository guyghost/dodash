# P2.1l — Une clôture simulée pendant le calcul de C

25 décembre 2026 · [Modèle](../../models/paper-stop-interlock.md) · [Revue](../../models/paper-stop-interlock.review.md) · [Mesures](evidence-paper-stop-interlock-2026-12-25.json)

**Deux répétitions locales, une seule sortie par scénario de franchissement.** Un autre processus Node calcule la révision 13 pendant que le contrôleur traite deux carnets synthétiques dans des projections séparées. Chaque opération rouvre SQLite et reconstruit l’acteur. Le moteur C et son portefeuille restent intacts.

## Résultat

La révision 12 protège 5,183766069736804 SOL LONG à 165,1895926307038 USD. Chaque carnet propose 10 SOL au meilleur bid. Les deux projections reçoivent le même résultat de C.

| Bid injecté | Pendant le calcul | Après livraison de C |
| --- | --- | --- |
| 165 USD | Sortie simulée de toute la position au VWAP de 165 USD | Résultat périmé ignoré, 3 événements, 1 sortie |
| 166 USD | Protection maintenue | Publication 13 acceptée à plat, 4 événements, 0 sortie de la projection |

Le calcul de C aboutit lui-même à plat. Pour éviter un faux positif, V1 et V2 injectent aussi un résultat tardif qui maintiendrait une position ouverte. Il ne peut pas la rétablir. Une version SQLite obsolète est refusée dans les deux scénarios ; après relecture, la génération de la protection distingue une clôture d’une simple observation. Un renvoi du même carnet avec sa version initiale est reconnu comme doublon.

| Essai | Durée de l’appel de calcul | Écriture de clôture terminée au plus tard à | Livraison au contrôleur (franchissement) |
| --- | ---: | ---: | ---: |
| 1 | 2 465,27 ms | +8,62 ms | +2 481,55 ms |
| 2 | 1 562,63 ms | +8,06 ms | +1 569,71 ms |

Temps monotones relatifs au début de `computeRestoreStep` dans le processus enfant. La mesure inclut l’initialisation et la fermeture du moteur ; elle démontre le chevauchement avec l’appel en cours, pas avec une instruction CPU précise. La livraison attend la fin du processus. Le créneau de 5 s et les horodatages du carnet sont injectés : **ces durées ne mesurent ni le délai de détection sur marché ni une cadence Cloudflare**.

## Reproduction et contrôles

Depuis la racine avec Node 22.23.3 et les dépendances du projet :

```sh
pnpm --filter @dodash/models build
d=$(mktemp -d)
for i in 1 2; do
  node apps/agent/test/stop-container/interlock-bench.mjs "$d/run$i" > "$d/run$i.json" || exit 1
  sqlite3 -readonly "$d/run$i/projection.sqlite" "PRAGMA integrity_check; SELECT runId,seq,json_extract(state,'$.status') FROM interlock_head; SELECT runId,seq,exit FROM interlock_exit;"
done
```

- **V1** — `models/paper-stop-interlock{,.machine}.test.ts` : LONG et SHORT, contact à égalité, profondeur insuffisante, trous, renouvellement prioritaire, révocation, identités, horloge, jeton, stabilité après clôture.
- **V2** — `interlock-store.test.mjs` : deux lecteurs, clôture avant et pendant calcul, ancien carnet après renouvellement, restauration après échec de transaction, altération des événements, de la tête et de la sortie.
- **V3** — `interlock-bench.test.mjs` : commande isolée, processus distinct, vérification SQL et témoin. Contrôle indépendant Python des deux bases en lecture seule : intégrité, ordre et contenu des sept événements, tête, prix, taille, sortie unique et bornes temporelles. Les deux bases sont identiques octet pour octet sur cette machine. Les empreintes des deux instantanés correspondent aux [preuves Cloudflare P2.1k3](evidence-paper-stop-restore-alarm-2026-12-24.json).

Aucune collecte ni exécution réelle. Le VWAP affiché n’est pas garanti. Le journal de simulation ne règle ni solde ni frais. Avant une exploitation continue, il reste à tester la surveillance sur cible, la gestion des trous et la réconciliation comptable avant reprise ; aucune campagne n’est armée.
