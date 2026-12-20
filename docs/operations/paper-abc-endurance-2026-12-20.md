# P1.7f — Arrêt au quatrième lot Cloudflare, 20 décembre 2026

**F1 Node 22 : parité. F1 workerd : échec reproduit. F2 : FAIL, banc fermé.** [Protocole](../../models/paper-abc-endurance.md) · [Revue](../../models/paper-abc-endurance.review.md). Aucun déclencheur autonome, marché, ordre réel, changement de forfait ou modification des applications existantes. Pas de nouvelle tentative autorisée par cette exécution.

## V1–V3 — vérifications locales

Deux passes SWI identiques, 144 préfixes de la démo inchangés, SHA-256 de l’oracle `9a88667ce135b88879ed32a93a4496e4e4231bd3a12def174447a5fcf19a8c94`. Sous Node 22.23.3, Tau avec preuves persistées : 144 lots en 359,945 s, 580 instantanés validés + 4 recalculés, 1 728 décisions, 152 opérations synthétiques. Interruption avant écriture 48, rapprochement 96 et arrêt durable validés. Simulation SWI des 147 admissions avec horloge injectée, contrôle de la pause et de l’expiration, limites et couverture statistique. 1 109 tests modèles, suite globale 20/20. Ces résultats ne démontrent pas la portabilité numérique.

Depuis la racine, dépendances compilées, SWI et Node 22.23.3 :

```sh
node packages/backtest/scripts/generate-abc-endurance.mjs
ABC_ENDURANCE_SWI=1 pnpm --filter @dodash/agent test test/abc-endurance/run.test.ts
ABC_ENDURANCE_TAU=1 pnpm --filter @dodash/agent test test/abc-endurance/wake.test.ts
CF="$PWD/node_modules/.bin/cf"
(cd apps/agent/test/abc-endurance && "$CF" deploy --dry-run)
node apps/agent/test/abc-endurance/workerd-parity.mjs
```

La dernière commande utilise Miniflare de Wrangler (4.173.1), un jeton local en mémoire et le bundle préconstruit. Elle **doit bloquer** une nouvelle mesure tant qu’elle échoue. Le contrôle initial de trois lots sous workerd était insuffisant. Le pilote écrit désormais les compteurs après chaque réponse vérifiée, sans attendre le prochain relevé de télémétrie.

## V4 — mesure unique et fermeture

Code `806ffe5`, bundle SHA-256 `f1e9906cdf9d1baa50f7e296043db868eecb19ff69658016af16f9df779d3a0d`. Worker `dodash-paper-abc-endurance`, seulement VERSION et LAB SQLite, accès temporaire. Version de mesure `2edabf6a-26cb-45b0-b154-e9231118d7b8`. Deux refus 403 (sans jeton, puis avec corps), sans RPC. Corrélation des événements par version et trace :

| Lot | HTTP | CPU Worker ms | CPU DO ms | Durée DO ms |
|---:|---:|---:|---:|---:|
| 1 | 200 | 0 | 5 709 | 6 755 |
| 2 | 200 | 1 | 2 970 | 3 493 |
| 3 | 200 | 0 | 2 832 | 3 359 |
| 4 | 500 | 1 | 2 792 | 3 321 |

Trois preuves vérifiées, 36 décisions, 16 instantanés. Seul le premier relevé complet a été sauvegardé avant l’erreur : 7 066 ms client, SQLite 589 824 octets, 69 lectures, 44 écritures, charge de ligne maximale estimée 279 470 octets, états 261 852 octets. Le statut RPC `ok` ne signifie pas succès HTTP. Pas de répétition ni de lecture postérieure du journal distant. La cause interne exacte et la révision finale distante ne sont donc pas attestées. Aucun p95 représentatif, aucune projection 28 jours, aucun pic mémoire distant. Verdict du modèle : `FAIL / unexpectedErrors`.

Fermeture en 66,952 s depuis émission, version privée `5887c363-ce2b-436d-aa05-1408c1c6653b`, après retrait du secret `d34cf31d-36fd-4c8f-8566-0f9d07bb1453`. Contrôle indépendant : workers.dev et prévisualisations désactivés, aucun domaine ni secret, copie locale supprimée. Base non effacée.

Prévision avant ouverture : 0,1711 USD hors abonnement, scénario Paid sans franchises disponibles, conservation SQLite 12 mois, logs 1 mois. Ni facture ni plafond fournisseur. Solde des franchises partagées non accessible. [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [Workers](https://developers.cloudflare.com/workers/platform/pricing/) · [Observability](https://developers.cloudflare.com/observability/pricing/).

## Diagnostic et condition de reprise

Le même bundle sous workerd reproduit les trois succès puis le 500. Instrumentation locale uniquement : `MISMATCH` avant transaction économique. Seule l’empreinte des décisions diffère au lot 4 : `POWER_QUARTER`, calcul `x ** (1/4)`, un pas de représentation binaire sur deux confiances, pour chacun des trois bras.

| Signal | x brut | Node 22 | workerd et Node 26.15.1 |
|---|---:|---:|---:|
| BTC ema-cross | 0.0001091008273478415 | 0.10220143906498039 | 0.1022014390649804 |
| XRP breakout | 0.0007326007326007326 | 0.16451929399933107 | 0.1645192939993311 |

Contrôle indépendant SWI sous Node 26, sans réécriture : empreintes des décisions différentes aux lots **4, 46, 63, 110** ; au lot 4, même empreinte que workerd. Entrées, indicateurs, opérations, omissions, livres et JSON public identiques sur 144 lots. Ce n’est pas une exécution workerd de 144 lots. Ne pas arrondir, substituer l’oracle, changer le calcul financier ni déduire que cet écart est toujours sans effet.

Avant reprise : examiner et versionner la référence numérique cible, rapprocher les écarts avec V1, imposer les 147 appels locaux du bundle exact, puis obtenir un nouvel accord pour une version isolée et son budget. Pas de test 24 h ni de C3 à ce stade.
