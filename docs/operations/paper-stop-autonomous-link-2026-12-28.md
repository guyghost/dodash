# Liaison HTTPS privée du collecteur paper C — qualification locale

28 décembre 2026 UTC · P2.1z6 · code `6cf2b33` · [Modèle](../../models/paper-stop-autonomous-link.md) · [Revue](../../models/paper-stop-autonomous-link.review.md) · [Diagnostic et tarifs](paper-stop-autonomous-network-2026-12-28.md)

**Les données et les accusés passent désormais entre deux processus sur la boucle locale.** Dix répétitions ont rendu 130 réponses synthétiques sur 130, sans deuxième envoi. Après interruption brutale du processus collecteur, le propriétaire a conservé le débit et refusé de déclarer l’arrêt confirmé. Il reste à qualifier une liaison sur l’hôte choisi : aucune conclusion ici sur le délai via Cloudflare, la disponibilité du marché ou la rentabilité. Le pilote reste bloqué.

## Ce que l’essai vérifie

Le [client](../../apps/agent/test/stop-autonomous/link-client.mjs) utilise le port du [transport existant](../../apps/agent/scripts/paper-stop-autonomous-transport.mjs). Le [processus fils](../../apps/agent/test/stop-autonomous/link-child.mjs) démarre sans environnement hérité ni API `fetch`, avec une base SQLite distincte. L’IPC de test règle les horloges, libère une réponse retardée et donne des compteurs de contrôle. Il ne transporte ni lectures, ni données marché, ni accusés faisant autorité. Les commandes et réponses passent par `POST /v1/link` en mTLS sur `127.0.0.1`, port éphémère. Le seul fournisseur de données est une [fixture](../../apps/agent/scripts/paper-stop-autonomous-fixture.mjs).

| Contrôle | Tests nommés | Résultat |
|---|---|---|
| V1 : ordre et identité | [Réducteur](../../models/paper-stop-autonomous-link.test.ts) `requires exact ACK once before read…`, `binds RESET to a new session…` ; [acteur](../../models/paper-stop-autonomous-link.machine.test.ts) `tracks every reducer transition…` | Les clés réservées sont consommées même si l’accusé manque. Une réponse antérieure reste recevable pendant la réservation suivante. Aucun redémarrage par réponse tardive. |
| V2 : pairs et messages | [TLS](../../apps/agent/test/stop-autonomous/link-tls.test.mjs) `missing or foreign certificates…`, `the right fingerprint and chain do not replace the required server name`, `the client refuses chunked overflow…` ; [codec](../../apps/agent/test/stop-autonomous/link-wire.test.mjs) `transfers exactly 256 KiB…`, `rejects crossed receipts…` | TLS 1.3, identité des deux certificats et noms vérifiés. JSON canonique, taille contrôlée pendant la lecture : 8 Kio en entrée, 352 Kio en réponse, 256 Kio décodés. Pas de redirection ni compression. |
| V3 : persistance et arrêt | [Origine](../../apps/agent/test/stop-autonomous/link-origin.test.mjs) `one-shot even before RESERVE…`, `prevents a second send…`, `refuses memory…` ; [intégration](../../apps/agent/test/stop-autonomous/link-integration.test.mjs) `…never delivers or refunds the owner…`, `lost STOP receipt…`, `watchdog persists…`, `synchronous owner cancellation…` | Perte de réservation : zéro départ. Perte de réponse, signal 429 ou données invalides : un départ, zéro remise au moteur, deux unités conservées pour le carnet. `STOP` unique, veto immédiat et confirmation séparée. Le délai réel de surveillance expire même si l’horloge de scénario est figée. |
| V4 : transport et temps | [Intégration](../../apps/agent/test/stop-autonomous/link-integration.test.mjs) `durable owner vectors and mTLS replies match memory…`, `…departure +… ±10 ms, full receipt…` | Un carnet suivant est livré pendant l’attente de la bougie SOL. Départ +490 ±10 ms admis ; +491 ±10 ms refusé avant la source. À +490, réception L2 à +2 000 ms ou bougie à +30 480 ms admise, +1 ms refusée ; réception à +499 ms non causale. |

Le [lanceur](../../apps/agent/test/stop-autonomous/link-lab.mjs) attend la sortie du fils avant d’effacer le dossier privé. Un premier essai avait laissé ce dossier après déconnexion du canal IPC : la base de test a été vérifiée et le dossier supprimé. La correction attend `exit` plutôt que `close`. Les tests d’intégration vérifient la disparition du répertoire, clés comprises, après les scénarios d’arrêt et d’échec.

## Mesures et contrôles indépendants

Dix exécutions du [banc](../../apps/agent/test/stop-autonomous/link-rehearsal.mjs), chacune avec deux sessions distinctes, sous Node 22.23.3 et OpenSSL 4.1.1. Pour chaque cas, le banc exécute la référence en mémoire puis le scénario mTLS, sans réutiliser de session, certificat ou base du collecteur entre les cas. Une écriture SQLite par vecteur est relue par le propriétaire avant la réservation distante. Il s’agit d’un journal de test, pas du journal économique du pilote.

| Par répétition | Lectures livrées | Poids | Durée locale min / médiane / max |
|---|---:|---:|---:|
| Quatre séries initiales de 201 bougies | 4 / 4 | 4 × 24 = 96 | 56,84 / 71,54 / 124,77 ms |
| Quatre paires de bougies, quatre carnets, puis un carnet SOL à +5 s simulées | 9 / 9 | 4 × 21 + 5 × 2 = 94 | 53,47 / 71,50 / 106,72 ms |

`groupMs` est mesuré sur l’horloge monotone du propriétaire, du lancement du premier groupe jusqu’à la livraison de toutes ses réponses sauf la bougie SOL volontairement retenue et au constat de tous les départs du groupe. Le carnet SOL suivant et la libération de la bougie interviennent **après** cette mesure. Ni démarrage des processus, ni traversée du tunnel, ni serveur de marché. Les bornes de 500 ms, 2 s et 30 s sont vérifiées séparément avec des heures injectées. **La durée locale ne prouve pas le respect des 500 ms sur cible.**

- Même empreinte SHA-256 des résultats triés à chacune des dix répétitions et sur la référence : `0b5d82b3a7adbe3959eb024da0c7d272b4cac2376eb8b34357b713403d43a441` (initial), `46f472ec05e5d64035d497c52b6f81a376a0944cccb2422c6d8f535e8666f766` (mixte). 30 réservations de groupe, 130 lectures, 1 900 unités cumulées et 20 arrêts confirmés côté mTLS ; pas un essai d’endurance.
- Contrôle additionnel hors chronométrage : comparaison directe des corps décodés du transport avant analyse JSON, **107 870 + 1 805 octets identiques** entre mTLS et canal en mémoire. Contrôle Python/SQLite indépendant en lecture seule : intégrité, recalcul des chaînes SHA-256, identité et unicité de chaque prise, totaux et arrêt des deux registres (6 et 12 entrées). Le collecteur ne connaît pas la date de réception du client : il n’écrit pas de `RESULT` fictif. Il garde donc pour ces essais courts le débit jusqu’à la dernière échéance possible. Ne pas extrapoler à quatre carnets toutes les cinq secondes pendant 24 h.
- Essai de panne séparé : interruption du seul fils de test après une prise L2 et avant réponse. Le client a constaté `UNCERTAIN`, `confirmed=false` ; renvoi et réouverture active refusés. Relecture indépendante du troisième registre : chaîne valide de deux entrées `RESERVE`, `CLAIM`, deux unités imputées, **aucun `STOP` inventé**.
- Empreinte du contexte natif inchangée sur deux reconstructions locales, sans Docker : `79f029b16be3e2f5c8663301e1dd9bf907b3c3b6457659939c4ecd8c0a0d6a95`. Ni l’image ni la configuration Cloudflare en veille n’ont été publiées ou remplacées.

## Reproduction

Depuis la racine, dépendances du dépôt installées, Node 22.23.3, commande `openssl` 3 ou ultérieure sur le `PATH`, environnement POSIX autorisant la boucle locale. Bash ou Zsh :

```sh
pnpm --filter @dodash/models check
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-autonomous-link paper-stop-autonomous-network paper-stop-autonomous-egress.test.ts paper-stop-autonomous-release.test.ts
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-autonomous-{market,transport}.test.mjs test/stop-autonomous/{link-integration,link-tls,link-origin,link-wire,network-collector,network-store,runtime,image}.test.mjs --maxWorkers=2
for i in {1..10}; do node --no-experimental-fetch apps/agent/test/stop-autonomous/link-rehearsal.mjs || break; done
```

86 tests modèles et 204 tests agent ciblés réussis, dont 9 + 66 propres à cette étape. `pnpm lint` : deux avertissements préexistants dans `apps/dashboard/src/styles.css` ; `pnpm check` et `pnpm test --concurrency=1 --env-mode=loose` (quatre workers Vitest) : 20/20 tâches chacun. 1 867 tests modèles, 2 218 agent réussis et 27 ignorés, 319 backtest réussis. Les quatre suites agent de la liaison sont passées dans la régression et séparément. Biome ciblé : 17 fichiers vérifiés et lint du fichier d’exports. Les tests de la liaison ne nécessitent ni jeton ni compte fournisseur.

## Cible Cloudflare

**Orientation retenue après les essais, 28 décembre 2026 : regrouper l’hébergement et l’exploitation du paper trading chez Cloudflare.** Pas de VM externe, de tunnel vers le Mac ni de collecteur à administrer chez un second fournisseur. Hyperliquid reste la source publique des prix. Le banc mTLS reste un test de panne local, pas un service à déployer. Cette décision d’hébergement ne vaut ni validation d’un nouveau modèle ni autorisation de dépense.

| Besoin | Cible | Situation dans le dépôt |
|---|---|---|
| Exécution et état de session | Worker, Durable Object SQLite, Container de calcul sans Internet | [Service en veille](../../apps/agent/test/stop-autonomous/cloudflare.config.ts). Le journal du propriétaire reste la référence pour les positions, le quota, la reprise et l’arrêt. |
| Historique intersessions et tableau de bord | D1 pour des vues de lecture reconstruisibles à partir des événements validés | À concevoir. L’[API actuelle](../../apps/dashboard-api/cloudflare.config.ts) interroge le service agent. Ne pas introduire deux sources de vérité ni attendre D1 pour protéger une position. |
| Exports, preuves et rejeu | R2 privé, séparé des autres campagnes | [Précédent R2 du projet](../../apps/agent/src/holdouts/cloudflare.config.ts), pas un stockage déjà relié au pilote. Ne pas réutiliser ce compartiment. |
| Lecture de marché | Worker via Workers VPC Network et Gateway | À qualifier. Pas de VM ni de Cloudflare Tunnel requis pour cette destination publique. |

**Priorité : vérifier le réseau avant de migrer des données.** [Workers VPC Network](https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/#egress-to-the-public-internet) permet la sortie depuis une alarme de Durable Object via le `fetch` de `cf1:network`, pas le `fetch` global. Les [IP dédiées Gateway](https://developers.cloudflare.com/cloudflare-one/traffic-controls/egress-policies/dedicated-egress-ips/) sont une option Zero Trust Enterprise. Le [dernier inventaire](./paper-stop-autonomous-network-2026-12-28.md) n’établit pas cette capacité. D1 et R2 ne changent pas le [quota Hyperliquid par IP](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits).

Les [politiques Gateway](https://developers.cloudflare.com/cloudflare-one/traffic-controls/egress-policies/) imposent une IPv4 secondaire. Le [profil actuel](../../models/paper-stop-autonomous-network-budget.ts) exige une IPv4 exclusive sans repli : ne pas le déclarer conforme en ignorant le secours. Avant toute mise en service : confirmer l’option et son prix, identifier les sorties primaires, secondaires et IPv6, exclure tout repli partagé et prouver le quota sur chaque chemin. Une future adaptation devra faire l’objet d’un modèle et d’une revue ; conserver entre-temps le refus `BUDGET`. Le pilote et le [retrait des historiques](./paper-stop-autonomous-retirement-2026-12-27.md) restent conditionnels.
