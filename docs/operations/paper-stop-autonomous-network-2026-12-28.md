# Connexion Hyperliquid du pilote paper C — diagnostic réseau

28 décembre 2026 UTC · `a031b1c` · [Qualification synthétique](paper-stop-autonomous-qualification-2026-12-27.md) · [Calcul du quota](paper-stop-autonomous-budget-2026-12-27.md)

**Aucune sortie à quota maîtrisé n’est établie sur le compte vérifié.** Le contrôle sans allocation du premier groupe de quatre bougies renvoie `BUDGET` avant envoi. Aucun appel marché, déploiement, abonnement, changement de règle, suppression ou lancement de journée.

## Compte Cloudflare, en lecture seule

Même compte que la qualification. `cf` 1.1.0, contrôles entre 00:12 et 00:16 UTC. Les quatre listes ont répondu sans erreur, à deux reprises. Ne pas publier les identifiants, les IP ni les réponses du compte.

| Contrôle | Constat | Portée |
|---|---:|---|
| `cf addressing leases list` | 0 | Aucune location visible dans l’espace d’adressage. |
| `cf addressing prefixes list` | 0 | Aucun préfixe détenu visible. |
| `cf zero-trust gateway rules list` | 0 | Liste entière vide, comme les lectures filtrées sur la sortie. |
| `cf workers-vpc services list` | 0 | Aucun service privé répertorié. Ce n’est pas une liste des tunnels ni une preuve d’absence d’infrastructure externe. |
| `cf workers deployments list` et `cf workers versions get` | v3 à 100 % | Empreinte de version conforme au retour en veille. `dormant.js`, aucune URL de version, seulement `IMAGE`, `OWNER`, `VERSION`. |

Ces listes ne disent pas quel contrat peut être souscrit. La configuration Gateway lisible ne démontre ni réservation d’IP ni absence d’autres usagers. Le SDK sait déclarer `bindings.vpcNetwork({ networkId: "cf1:network" })` ; la déclaration seule ne réserve rien. Aucun changement de compte ne découle du diagnostic.

## Choix de la connexion

**Décision révisée le 28 décembre : [hébergement intégral chez Cloudflare](./paper-stop-autonomous-link-2026-12-28.md#cible-cloudflare), sortie standard partagée (piste 3).** Le [profil P2.1z7](paper-stop-autonomous-shared-2026-12-28.md) distingue le budget interne de la disponibilité de l’IP. Les deux premières pistes restent des comparaisons, pas un plan de provisionnement. Les constats d’inventaire et les répétitions du collecteur ci-dessous précèdent cette décision.

1. **Piste écartée : collecteur privé à IPv4 fixe exclusive**, hébergé en continu indépendamment du Mac. Le moteur, le journal, le superviseur et l’arrêt restent sur Cloudflare. Le collecteur ne connaît que deux types de lecture et les quatre actifs, jamais les ordres ou le portefeuille. Le Worker s’y connecte par [Workers VPC Service](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/) et Cloudflare Tunnel, sans URL publique. Vérification TLS complète et authentification du client. Ce service VPC est en [bêta](https://developers.cloudflare.com/workers-vpc/platform/limits/) ; le serveur et son IP ne sont ni provisionnés ni chiffrés. Le délai jusqu’au départ effectif du collecteur doit rester ≤ 500 ms, même après réservation durable. Mesurer ce point sur la cible avant tout pilote. Si l’hôte partage son IP, ne permet pas de borner les autres usages ou dépend du poste personnel, refuser.
2. **Option à réexaminer en cas de saturation mesurée** : [IP dédiées Gateway](https://developers.cloudflare.com/cloudflare-one/traffic-controls/egress-policies/dedicated-egress-ips/), option Zero Trust Enterprise. Il faudrait vérifier les politiques et tous les chemins de secours, puis utiliser le `fetch` d’une [liaison VPC Network](https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/), pas le `fetch` global. Une adresse dédiée au compte n’est pas nécessairement réservée au pilote. Aucune option Enterprise présumée, aucun devis ni changement de forfait.
3. **Choix retenu : `fetch` direct sur IP partagée**, uniquement sous le profil explicite `CLOUDFLARE_SHARED_V1`. [Hyperliquid](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits) mutualise 1 200 unités REST/minute par IP. Une requête qui réussit ne prouve pas une réservation. Le [modèle](../../models/paper-stop-autonomous-egress.ts) calcule 24 par première série de 201 bougies, 21 par paire, 2 par carnet. Plafond interne : `4 × 24 + 48 × 2 = 192` par minute glissante ; somme des plafonds sur la journée : 162 444 unités. Le trafic tiers est inconnu. Même compteur si Cloudflare change d’adresse ; arrêt sur 429, sans repli ni relance.

## Écart entre préparation et lancement à `a031b1c`

- Le [dossier privé](../../apps/agent/scripts/paper-stop-autonomous-release-admission.mjs) lie chaque pièce au manifeste, au défi, à la configuration et à la version. Le contenu `evidence` de la pièce `BUDGET` reste opaque : le contrôle de l’enveloppe ne prouve pas que le quota correspond à l’IP utilisée.
- Le [transport](../../apps/agent/scripts/paper-stop-autonomous-transport.mjs) et le [journal](../../apps/agent/test/stop-autonomous/journal-budget.mjs) acceptent séparément une allocation injectée. Le [banc](../../apps/agent/test/stop-autonomous/fixture.mjs) utilise `sim-egress` et le [runtime](../../apps/agent/test/stop-autonomous/runtime.mjs) exige un plan simulé. Leurs succès ne constituent pas une connexion exploitable. Le [lecteur](../../apps/agent/scripts/paper-stop-autonomous-market.mjs) date aujourd’hui l’appel direct ; avec un intermédiaire cette heure ne serait pas celle du départ vers Hyperliquid.
- Tests de référence : `pnpm --filter @dodash/models exec vitest run paper-stop-autonomous-egress.test.ts paper-stop-autonomous-release.test.ts` (31 réussis), `pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-autonomous-market.test.mjs scripts/paper-stop-autonomous-transport.test.mjs test/stop-autonomous/journal.test.mjs --maxWorkers=2` (79 réussis).

Avant exploitation : valider les preuves de route, de quota et de délai de bout en bout, contractualiser l’hébergement et le budget, qualifier l’accès réellement déployé puis le pilote séparément. Le [retrait des historiques](paper-stop-autonomous-retirement-2026-12-27.md) reste conditionnel.

## P2.1z5 — Vérification locale du 28 décembre, code `6473005`

**Le collecteur simulé conserve le résultat économique du lecteur direct. L’admission réelle reste bloquée.** Aucune sortie vérifiable dans l’inventaire : même avec une pièce de test bien formée, l’absence d’observation indépendante donne `BLOCKED`, allocation nulle, puis `BUDGET` sur le premier groupe. Ce contrôle hors ligne ne signe rien. Le [modèle approuvé](../../models/paper-stop-autonomous-network.md) et sa [revue](../../models/paper-stop-autonomous-network.review.md) ne couvrent que le banc local.

### V1 — Identité et preuve

- [Machine](../../models/paper-stop-autonomous-network.machine.test.ts) : `matches the pure reducer through success, veto, invalid ordering and a delayed response`. [Réducteur](../../models/paper-stop-autonomous-network.test.ts) : `locks a reset generation…`, `keeps every veto and failed attempt terminal…`, `accepts equality at both extremes…`. Une tentative consommée reste fermée.
- [Contrôle du profil](../../models/paper-stop-autonomous-network-budget.test.ts) : `rejects individually valid substitutions…`, `rejects shared egress…`, `enforces finite bounded costs…`. [Diagnostic signé](../../apps/agent/scripts/paper-stop-autonomous-release-admission.test.mjs) : `a signed opaque, malformed, oversized or noncanonical report loses only BUDGET`, `observations are pinned once…`, `the private diagnostic reads the version from the dormant actor…`. Le contenu décodé de la pièce est un JSON canonique d’au plus 4 096 octets. L’observation ne provient pas de la commande. Ni nouvelle signature ni droit de lancement.

### V2 — Lecture et arrêt

- [Port de test](../../apps/agent/test/stop-autonomous/network-collector.test.mjs) : `rebuilds only the two anonymous POST shapes…`, `rejects non-reserved data…`, `authenticates both capability identities…`, `STOP cancels a lost reply…`, `429 never becomes a valid receipt`. [Lecteur](../../apps/agent/scripts/paper-stop-autonomous-market.test.mjs) : `requires exact owner confirmation then collector reservation before read…` et `cannot dispatch after a lost collector reservation acknowledgment`.
- [Registre du collecteur](../../apps/agent/test/stop-autonomous/network-store.test.mjs) : `two live connections see one claim…`, `losing a claim acknowledgment after COMMIT never grants a second claim`, `keeps all 48 recent L2 debits…`. La réservation du propriétaire et celle du collecteur sont distinctes : le second registre interdit les doubles départs, il ne double pas la consommation. Après perte d’accusé des quatre premières lectures, les 96 unités restent imputées, sans reprise automatique.
- Le [canal injecté](../../apps/agent/test/stop-autonomous/network-collector.mjs) vérifie l’identité d’objets immuables propres à chaque échange dans le même processus. Ce n’est ni une liaison distante authentifiée, ni un serveur exposé. L’heure de départ est celle de l’appel au port marché injecté, pas une mesure de sortie de paquet IP. Aucun `fetch` de secours. La preuve synthétique reproduit le format DAY, mais le journal économique conserve `SIM-PAPER-C-DAY-v1` et `SIMULATE`.

### V3 — Rejeu croisé et mesures

[Essai intégré](../../apps/agent/test/stop-autonomous/runtime.test.mjs) : `direct` et `collector keeps six L2 slots live through a delayed candle…`, `a lost collector receipt vetoes the owner…`. [Bornes](../../apps/agent/test/stop-autonomous/network-collector.test.mjs) : `actual departure … ±10 ms`, `a queued command cannot backdate departure…` et `no route in the account inventory…`. Départ à +490 ±10 ms admis, +491 ±10 ms refusé **avant** l’appel. Pour le premier cas, réception du carnet à +2 000 ms et de la bougie à +30 480 ms admises ; +1 ms refusée dans les deux cas. Le journal débite à la borne haute, le délai de la bougie part de la borne basse.

Un passage direct et deux par collecteur, en plus des tests, sous Node 22.23.3 `--no-experimental-fetch`, SQLite sur disque et horloges simulées. Les trois parcours ont produit les mêmes appels dans le même ordre, la même chaîne économique et le même livre après rejeu à froid :

| Contrôle | Résultat par parcours |
|---|---|
| Clôtures / requêtes / vente sur stop | 13 / 119 / une vente simulée sur SOL |
| Bougies / carnets | 52 requêtes, 900 lignes / 67 lectures L2 |
| Débit pondéré | `4 × 24 + 48 × 21 + 67 × 2 = 1 238` ; pic observé 108 par 60 s, sans réduire la réserve de 192 |
| Journal propriétaire | 255 événements acquittés, puis `STOP` ; 80 lignes de budget, 119 tentatives distinctes |
| Collecteur seulement | 79 vecteurs dont un mixte, 119 prises uniques, 119 résultats, un `STOP` ; 318 entrées |
| Racine avant `STOP` | `37c3b7405c3b922bf615fc3b3fca49589384194fb74e18bedf824213e04497ed` |
| Livre | `6d54581cec3a19516754ee729a8bf303db8e33f7a5a872ac69414b8d74dd4d4a` |

À C13 le carnet SOL part avant les quatre bougies. Six autres carnets passent de +5 à +30 s avant le retour de la bougie SOL à +30 s. La vente à +35 s précède la publication du calcul. Relecture indépendante Python/SQLite en lecture seule : intégrité des cinq fichiers, égalité des événements, fragments, unicités et accusés entre direct et collecteur, comparaison des vecteurs et prises, recalcul des poids, des 119 clés de réponse et des 318 maillons du collecteur. Le groupe mixte correspond à deux débits familiaux du propriétaire. Les deux répétitions par collecteur sont identiques octet pour octet, par type de fichier ; la base directe diffère par son allocation. Les fichiers de test ne constituent pas une archive de marché.

Deux reconstructions locales du contexte natif, sans construction Docker : même empreinte [que la qualification](paper-stop-autonomous-qualification-2026-12-27.md), `79f029b16be3e2f5c8663301e1dd9bf907b3c3b6457659939c4ecd8c0a0d6a95`. Les contrôleurs du Worker et du collecteur ne font pas partie du calcul. Les deux tests `workerd` portent sur les chemins historiques, pas sur un tunnel effectif.

### Fenêtre glissante à pleine charge

Un essai de saturation a mis en évidence un arrêt prématuré après 48 lectures réussies : le premier registre appliquait aux départs confirmés la marge de 500 ms réservée aux départs inconnus. Le [registre corrigé](../../apps/agent/test/stop-autonomous/network-store.mjs) rejoue `RESULT` avec le réducteur avant de retenir la borne haute établie. Il conserve le plafond le plus prudent si une réponse manque. Aucun relèvement du quota, aucun effacement de tentative.

- `four books every 5 s keep moving…` : 13 groupes de quatre carnets, dont un après réouverture au passage de la minute ; 52 départs au total, jamais plus de 48 sur 60 s glissantes.
- `replays only bound receipts…` : après un départ attesté à +200 ±50 ms, le premier groupe reste compté à 60 s +249 ms, puis sort de la fenêtre à +250 ms. Sans résultat, le test `keeps all 48 recent L2 debits…` conserve la borne +500 ms. Une variation réelle de latence peut donc encore bloquer un groupe ; ne pas relancer ni élargir la fenêtre.

**Charge réseau synthétique, sans décision économique.** Une journée accélérée du seul transport et du collecteur, `fetch` global désactivé : quatre carnets tous les 5 s, du premier réveil +5 s à minuit exclu, et les 288 groupes de quatre bougies, dernier réveil inclus. Horloge fixe par créneau, décalage nul, deux connexions réservées hors marché, confirmation du propriétaire injectée. Les positions sont supposées pour charger le transport, pas produites par une stratégie. Aucune attente réelle de 24 h.

| Contrôle | Constat |
|---|---:|
| Groupes / dont mixtes | 17 209 / 286 |
| Réservations / départs / réponses acceptées | 69 980 / 69 980 / 69 980 |
| Bougies / carnets | 1 152 / 68 828 |
| Poids cumulé / pic sur 60 s | 161 860 / 184 |
| SQLite du collecteur seul, en mémoire, après `STOP` et relecture | 96 804 864 octets |

Recoupement indépendant de la grille en secondes depuis minuit : carnets `365, 370, …, 86 395`, bougies `360, 660, …, 86 460`. Compter quatre lectures par famille et sommer les poids sur `(t − 60, t]`. Le pic de 184 correspond à la première série et 44 carnets. Ce scénario n’atteint pas la somme des plafonds du budget journalier car il ne lit aucun carnet avant la première clôture. Il ne valide ni les écritures sur disque de l’hébergeur, ni la capacité SQLite du propriétaire Cloudflare, ni le pilote.

### Reproduction des tests ciblés

Depuis la racine, avec les dépendances du dépôt et Bash ou Zsh :

```sh
pnpm --filter @dodash/models check
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-autonomous-network paper-stop-autonomous-egress.test.ts paper-stop-autonomous-release.test.ts
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-autonomous-{admission,market,transport,release,release-admission,release-proof}.test.mjs test/stop-autonomous/{network-store,network-collector,runtime,finish,journal,watch,control,workerd,qualification-workerd}.test.mjs --maxWorkers=2
```

77 tests modèles et 267 tests agent réussis. Régression après correction : `pnpm check` et `pnpm test --concurrency=1 --env-mode=loose` (quatre workers Vitest), 20/20 tâches chacun ; 1 858 tests modèles, 2 152 agent réussis et 27 ignorés, 319 backtest réussis. `pnpm lint` sans erreur, deux avertissements CSS antérieurs. Biome `check` sur les 26 fichiers de code et tests hors `models/index.ts` ; ce dernier passe le lint, sans réordonner ni reformater tout le fichier d’exports existant. Les essais sont synthétiques : aucune estimation du rendement, de la disponibilité de l’IP ou de la latence du tunnel n’en découle.

## Comparaison historique — tarifs publics du 28 décembre 2026

L’hébergement Linux externe a été étudié avant la décision de rester chez Cloudflare. **Aucune commande passée.** Ces tarifs ne chiffrent pas la sortie Gateway.

| Candidat [DigitalOcean Basic Regular](https://www.digitalocean.com/pricing/droplets) | USD/h | 24 h de VM seule | Plafond mensuel du forfait |
|---|---:|---:|---:|
| 1 vCPU partagé, 1 Gio, SSD 25 Gio | 0,00893 | ≈ 0,21 USD | 6 USD |
| 1 vCPU partagé, 2 Gio, SSD 50 Gio | 0,01786 | ≈ 0,43 USD | 12 USD |

- Le chiffrage initial partait de 1 Gio. Passer à 2 Gio ne garantit pas de meilleurs délais réseau. [Facturation](https://docs.digitalocean.com/products/droplets/details/pricing/) du forfait groupé à la seconde, minimum 60 s ou 0,01 USD selon le plus élevé, plafonnée à 672 h par mois. Éteindre la VM ne suffit pas à arrêter sa facturation. Hors taxes, sauvegardes, temps de préparation, trafic excédentaire, Cloudflare et supervision. Ce n’est pas le [coût total du pilote](paper-stop-autonomous-budget-2026-12-27.md) ni une valeur admissible pour `totalCost` à elle seule.
- [IPv4 réservée](https://docs.digitalocean.com/products/networking/reserved-ips/details/pricing/) gratuite tant qu’elle reste affectée ; détachée, tarif affiché de 5 USD/mois avec seuil de facturation. [Une seule VM à la fois](https://docs.digitalocean.com/products/networking/reserved-ips/details/limits/) ne prouve pas qu’un seul processus consomme le quota. [Configurer la sortie](https://docs.digitalocean.com/products/networking/reserved-ips/how-to/outbound-traffic/) est une opération distincte de l’attribution de l’IP ; la vérifier aussi après redémarrage. Refuser toute sortie de secours non attestée, y compris via l’adresse primaire ou IPv6.
- Cette piste aurait nécessité une liaison privée via [Workers VPC Service](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/) et Tunnel, avec certificat client et validation complète du serveur, sans port de collecte public.

Avant tout pilote, mesurer le chemin complet, réservation et écriture durable comprises, puis vérifier le veto, le coût total, les conditions du profil signé (exclusivité seulement pour le profil fixe), le décalage d’horloge et l’absence de renvoi après interruption. La validation locale n’autorise ni le provisionnement, ni le test marché, ni le pilote.
