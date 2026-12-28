# Pilote paper C — clôture après rejeu indépendant anticipé

28 décembre 2026 UTC · P2.1z9 · [Amendement](../../models/paper-stop-autonomous-signed.md#amendement-2026-12-28--p21z9-avancer-le-second-rejeu-sans-avancer-le-verdict) · [Revue](../../models/paper-stop-autonomous-signed.review.md#revue-de-lamendement-du-2026-12-28--p21z9) · [Mesures expurgées](evidence-paper-stop-autonomous-signed-replay-2026-12-28.json)

**Clôture locale réussie : `COMPLETE` et audit indépendant `MATCH`.** Les trois calculs natifs ont abouti au même livre. Le dernier réveil a pris **8,217 s** sur les 120 s disponibles. Aucun délai supplémentaire. Il s’agit d’une journée synthétique accélérée, sans accès au marché, pas d’une exécution sur Cloudflare.

| Contrôle | [Deuxième essai P2.1z8](paper-stop-autonomous-signed-2026-12-28.md) | Nouvel essai P2.1z9 |
|---|---:|---:|
| Publications / décisions / ventes sur stop | 288 / 1 152 / 6 | 288 / 1 152 / 6 |
| Révisions recalculées par le second lecteur avant le suffixe | 0 | 287 |
| Vérification finale, lectures SQLite comprises | 118,517 s, interrompue | 6,874 s, achevée |
| Dernier réveil, nettoyage compris | 120,012 s | 8,217 s |
| Dernière écriture | `HALT` | `RECONCILED` |
| Tranche 1 447 | `RUNNING` avec veto | `COMPLETE`, sans propriétaire |

La mesure `coldMs` commence après le rattrapage des deux files et le gel de `FINISH`. Elle inclut le contrôle du préfixe, le recalcul du dernier cycle, la fermeture des lecteurs et le second contrôle du journal. Le dernier réveil inclut aussi le traitement de C288, l’attente des files et la fermeture opérationnelle. Les 111,783 s restantes sont une marge **observée localement**, pas une garantie. L’ensemble du cas Vitest a pris 231,764 s. Les deux journaux précédents restent arrêtés et n’ont pas été réutilisés.

## Ce qui a changé

- Le producteur et le premier lecteur continuent de calculer au fil des publications. Le [second lecteur](../../apps/agent/test/stop-autonomous/signed-replay.mjs) démarre à C2 depuis la ligne 1 et reste décalé d’une publication. Chaque lecteur a son propre processus natif et ses propres comptes. Le nombre de révisions provient des publications effectivement recalculées, pas du nombre de travaux demandés. Après transfert contrôlé, les deux lecteurs repartent de zéro.
- Les travaux sont sérialisés par lecteur, bornés dès leur soumission et révocables. Un arrêt ou la perte d’un lecteur en attente entraîne la révocation de la session et la suppression de l’alarme. Un diagnostic à froid ne peut pas clore le journal.
- Après `FINISH`, l’[acteur](../../models/paper-stop-autonomous-replay.machine.ts) exige la continuité avec le point C287. Les entrées, débits et accusés sont relus. La tête et la chaîne des accusés du préfixe doivent concorder avec cette lecture. Le dernier cycle est recalculé séparément. Les deux témoins et les deux chaînes doivent coïncider avant la fermeture des lecteurs. Le [journal](../../apps/agent/test/stop-autonomous/journal.mjs) relit alors SQLite avant d’autoriser une seule écriture `RECONCILED` sous le délai de la tranche d’origine.

## Vérification indépendante

- Sur ce nouveau fichier : 2 796 événements, 2 795 accusés, `FINISH` en 2 795 puis `RECONCILED` en 2 796. Aucun veto. La tranche finale est liée à la racine terminale. Le test Node vérifie séparément l’absence d’alarme et le refus d’un réveil supplémentaire ; le fichier seul ne prouve pas l’absence d’alarme.
- Les événements, états et charges utiles des lignes 2 à 2 795 sont identiques à ceux des deux essais P2.1z8, hors racines propres à chaque journal. Les 479 renouvellements, 292 débits et 24 216 unités internes n’ont pas changé. Les 1 158 réponses sont injectées, sans trafic Internet.
- Le [contrôle Python](../../apps/agent/test/stop-autonomous/signed-check.py) inchangé vérifie en lecture seule l’intégrité SQLite, les grilles, les débits, les exécutions, les frais et les comptes en décimal à 10⁻⁹ USD. Il rend `MATCH` (0). Quatre copies privées ont été refusées (`INVALID_JOURNAL`, 1) : sceau du premier accusé modifié, accusé de `FINISH` absent, propriétaire réintroduit sur la dernière tranche ou empreinte du premier débit modifiée. L’empreinte de l’original est restée identique.
- La fixture force les six sorties au premier contact. Le solde final de 39 965,39 USD pour 40 000 USD initiaux, dont 3,23 USD de frais débités, illustre le rapprochement. Il ne mesure pas la rentabilité. Le vérificateur indépendant ne certifie ni les indicateurs natifs ni les signatures d’exploitation.

## Tests et reproduction

| Exigence | Couverture |
|---|---|
| V5 | [Sélection et parité XState](../../models/paper-stop-autonomous-signed.cut.test.ts) : `holds C1…`, `starts fresh at a recovery…`, `rejects duplicate…`, `requires the FINISH identity…`, `keeps XState…`. |
| V6 | [Session](../../apps/agent/test/stop-autonomous/signed-session.test.mjs) : `independent slow reader…`, `forged old ACK…`, `STOP cancels both queues…`, `early alarms…`. [Rejeu](../../apps/agent/test/stop-autonomous/signed-cold.test.mjs) : `an earlier snapshot…`, `a diagnostic FINISH…`, `expiry during synchronous validation…`, `incremental and cold C1 recomputation…` (livre divergent malgré empreintes recalculées). [Journal](../../apps/agent/test/stop-autonomous/signed-journal.test.mjs) : `only one signed FINISH receipt…`, `a different final…`, `…blocks signed closure` avant, pendant et après relecture. |
| V7 / V4 | [Journée native](../../apps/agent/test/stop-autonomous/signed-session.test.mjs) : `288 signed DAY native publications, independent replay and durable closure`, audit Python et quatre refus sur copies ci-dessus. |

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-autonomous-signed paper-stop-autonomous-replay
pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/signed-
umask 077
D=$(mktemp -d)
env -i HOME="$HOME" USER="$USER" PATH="$PATH" TMPDIR="$D" LANG=en_US.UTF-8 PAPER_SIGNED_DAY=1 pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/signed-session.test.mjs -t 'V7/V4:'
python3 -B apps/agent/test/stop-autonomous/signed-check.py "$D"/signed-day-*/owner.sqlite
```

Conserver le dossier privé. Chaque exécution crée ses propres clés éphémères, défi et journal ; ne pas attendre la même empreinte SQLite. L’empreinte du contexte de l’image native demeure `79f029b16be3e2f5c8663301e1dd9bf907b3c3b6457659939c4ecd8c0a0d6a95`.

## Régression

`pnpm check` et `pnpm test --concurrency=1 --env-mode=loose` : 20 tâches réussies sur 20, avec environnement filtré et quatre workers Vitest pour les tests. 1 916 tests modèles, 2 329 agent et 319 backtest réussis. Les 28 tests agent ignorés par défaut comprennent V7/V4, exécuté séparément. `pnpm lint` : deux avertissements CSS préexistants. Biome ciblé et contrôle des secrets réussis. La mesure V7 précède l’explicitation du champ `complete: false` sur les points intermédiaires (non consulté par le réducteur à cette étape) ; les tests de parité et de session ont vérifié cette forme, sans seconde journée chronométrée.

## Étape suivante

Qualifier sur Cloudflare une version privée capable d’exécuter et d’arrêter les trois calculs avec le Durable Object comme propriétaire. Mesurer la mémoire, les délais, la reprise et le rapprochement sur données synthétiques, avec retour en veille. L’exercice local ne qualifie ni ce déploiement ni une journée de collecte sur IP partagée. La [sonde précédente](paper-stop-autonomous-shared-2026-12-28.md#réveil-anticipé) établit seulement la connectivité ponctuelle et le dernier retour observé en veille v7.

Aucune publication ni autorisation de lancement ici. Le 31 janvier 2027 reste un candidat non programmé ; calendrier exclusif, justificatifs réels et accord distinct restent nécessaires. Le [retrait des anciennes instances](paper-stop-autonomous-retirement-2026-12-27.md) attend un remplacement opérationnel prouvé et des archives vérifiables.
