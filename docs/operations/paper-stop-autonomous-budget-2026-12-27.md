# Pilote paper C de 24 h — coût Cloudflare et quota Hyperliquid

27 décembre 2026 · Diagnostic en lecture seule sur `181d9df` · [Préparation locale](paper-stop-autonomous-release-2026-12-27.md) · [Conditions de publication](../../models/paper-stop-autonomous-release.md)

**Le compte avait la capacité de calcul nécessaire pour une instance. Le coût total et la disponibilité du quota réseau ne sont pas établis.** Le candidat reste `staged / BLOCKED`. Aucun achat, déploiement, accès au marché, changement de compte, reçu `BUDGET` ou réservation de créneau.

## Mise à jour du 28 décembre 2026

Le [profil partagé P2.1z7](paper-stop-autonomous-shared-2026-12-28.md) remplace la recherche d’une sortie exclusive pour le paper trading. Les 192 unités sont un plafond **interne**, pas une réservation. Les 1 008 unités restantes ne sont ni mesurées ni garanties. La preuve signée doit indiquer cette incertitude et l’arrêt sur 429. Les calculs de coût et de charge restent utiles ; la vérification d’exclusivité décrite ci-dessous ne s’applique qu’au profil fixe. Le [service a depuis été publié en veille](paper-stop-autonomous-qualification-2026-12-27.md).

## Décision proposée le 27 décembre (historique)

1. **Avant de payer pour une IP**, vérifier si le compte dispose déjà d’une sortie dédiée Gateway dans *Address space → Leased IPs*, avec une route de secours maîtrisée. Sinon, comparer au prix d’un relais privé déjà disponible à IP fixe, indépendant du poste local. Un relais serait un changement d’architecture à examiner séparément : authentification, deux lectures publiques autorisées seulement, absence de renvoi, mesure du départ réel, respect des délais et arrêt en cas d’incertitude. Ne pas acheter une offre Enterprise pour ce seul essai sur la base de cette estimation.
2. **Avant même de publier la version en veille**, établir le coût et l’espace restant du registre, choisir la politique de planification et conserver la limite d’une instance. Recontrôler nom, droits, capacité et repli sur la configuration exacte. La version en veille ne nécessite pas d’IP marché, car elle ne doit jamais envoyer de requête ni démarrer de conteneur.
3. **Avant toute activation**, obtenir les soldes mensuels et le budget autorisé, mesurer les frais annexes et prouver le quota sur toutes les sorties possibles. L’accord de publication, la qualification active et l’autorisation du pilote restent distincts.

## Une instance `standard-2` pendant 24 h

`cf containers usage` indiquait au moins 1 vCPU, 6 144 MiB de mémoire et 12 000 MB de disque disponibles. C’est une photographie, pas une réservation ni le solde de consommation inclus. Les [tarifs Containers](https://developers.cloudflare.com/containers/platform/pricing/) comptent le temps de fonctionnement par tranches de 10 ms, la mémoire et le disque provisionnés, et le CPU utilisé. En USD, hors forfait Workers Paid de 5 USD/mois, pour 86 400 s dans **une** période de facturation :

| Consommation incluse encore disponible | Mémoire 6 GiB | Disque 12 GB | Total si CPU actif nul | Total à 1 vCPU continu |
|---|---:|---:|---:|---:|
| Intégralité des trois franchises | 1,071000 | 0,022176 | 1,093176 | 2,371176 |
| Aucune | 1,296000 | 0,072576 | 1,368576 | 3,096576 |

Le CPU nul est une limite théorique, pas une prévision. Pour `t` secondes en fonctionnement et `u` secondes de vCPU actif, retrancher au plus les franchises **restantes** `m`, `d`, `c` en GiB-s, GB-s et vCPU-s respectivement :

```text
USD = max(0, 6t − m) × 0,0000025 + max(0, 12t − d) × 0,00000007 + max(0, u − c) × 0,000020
m ≤ 25 × 3 600 ; d ≤ 200 × 3 600 ; c ≤ 375 × 60
```

La dernière collecte est prévue à fin de journée +60 s. Ajouter démarrage, rapprochement, arrêt et toute durée de reprise. Par exemple, avec 350 s supplémentaires, à pleine charge sans franchise : **3,109120 USD**. Cette marge illustrative n’est pas un délai garanti ; le [bail DAY](../../models/paper-stop-autonomous-admission.ts) peut aller jusqu’à fin de journée +24 h. Ventiler les mesures si la fenêtre traverse deux cycles de facturation. La date candidate du 31 janvier 2027 ne détermine pas les dates de facturation du compte.

### Pourquoi 3,10 USD ne plafonne pas la facture

- **[Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/)** : un objet non hibernable pendant 24 h représente `86 400 × 0,128 = 11 059,2 GB-s`. Après 400 000 GB-s inclus par mois, l’excédent est arrondi au million supérieur. Selon le cumul du compte, cette seule durée peut ne rien ajouter ou faire franchir un palier de **12,50 USD**. Exemple : 390 000 GB-s avant le pilote → 401 059,2 après, soit un palier supplémentaire. Compter aussi les objets de supervision et les appels RPC ou alarmes (1 million inclus, puis 0,15 USD/million).
- **SQLite du Durable Object** : 25 milliards de lignes lues et 50 millions écrites incluses par mois, puis respectivement 0,001 et 1 USD par million ; 5 GB-mois inclus puis 0,20 USD/GB-mois. `setAlarm` compte pour une écriture. Les données conservées après l’arrêt restent comptabilisées. Le [journal](../../apps/agent/test/stop-autonomous/journal-sql.mjs) écrit plusieurs lignes par événement ; une requête marché ne correspond pas à une écriture SQL.
- **Capacité SQLite** : [10 GB par objet](https://developers.cloudflare.com/durable-objects/platform/limits/). Le seul plafond de lecture [HTTP](../../apps/agent/scripts/paper-stop-autonomous-market.mjs), `70 272 × 256 Kio = 18 421 383 168 octets`, ne prouve pas que le journal tiendra. Ce produit de maxima n’est **ni** une prévision **ni** la taille stockée. Mesurer la croissance réelle, index, fragments, accusés, opérations et marge de clôture compris. Le [scénario synthétique de 24 h](paper-stop-autonomous-2026-12-26.md) ne comptait que 256 lectures L2.
- **[Workers](https://developers.cloudflare.com/workers/platform/pricing/)** : 10 millions de requêtes et 30 millions de ms CPU incluses par mois, puis 0,30 et 0,02 USD par million respectivement. Ajouter selon l’usage les journaux, alertes, trafic sortant, registre et solution réseau. Les POST du Worker ne sont pas des sorties Internet du moteur de calcul. Ne pas assimiler les appels HTTP sortants à autant d’invocations facturées du Worker.

Aucun solde mensuel attesté. `costLimit: 12` est une valeur de test, pas une autorisation de dépenser ni une coupure automatique. Les limites de dépenses [Workers](https://developers.cloudflare.com/workers/platform/spend-management/) peuvent interrompre les autres Workers du compte, et celles des [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/spend-management/) excluent les données conservées. Aucune limite du compte n’a été modifiée.

## Réservation du quota par IP

[Hyperliquid](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits) mutualise **1 200 unités REST/minute par IP**. [Le modèle](../../models/paper-stop-autonomous-egress.ts) arrondit prudemment chaque supplément de bougies à la tranche supérieure de 60 lignes ; la documentation ne détaille pas l’arrondi. [Grille DAY](../../models/paper-stop-day.ts) : 288 révisions, quatre produits, 3 100 lignes de bougies, raccords compris.

| Famille | Plafond de requêtes | Poids unitaire réservé | Unités sur la journée |
|---|---:|---:|---:|
| Première série de 201 bougies | 4 | 24 | 96 |
| Paires suivantes | 1 148 | 21 | 24 108 |
| Carnets L2 | 69 120 | 2 | 138 240 |
| Somme des plafonds | 70 272 | — | 162 444 |

Avec 48 carnets et quatre requêtes de bougies sur 60 s glissantes, réserver `48 × 2 + 4 × 24 = 192` unités (16 %), même si les paires suivantes ne demandent que 180 avec ces mêmes carnets. Le cumul de **tous** les autres usages doit rester à **1 008** au plus pour une réservation de 192, sur toute la durée du bail. La somme journalière ne remplace pas cette vérification. Ni un compteur local ni l’absence de réponse 429 ne prouvent la capacité d’une IP partagée.

La voie Cloudflare documentée est [Workers VPC Network](https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/#egress-to-the-public-internet) via `cf1:network` et le `fetch` de la liaison, y compris depuis une alarme. Le `fetch` global ne passe pas par Gateway. Les [IP dédiées Gateway](https://developers.cloudflare.com/cloudflare-one/traffic-controls/egress-policies/dedicated-egress-ips/) sont une option Zero Trust Enterprise, exclusives au **compte**, pas au pilote. L’option n’est pas confirmée et la [configuration actuelle](../../apps/agent/test/stop-autonomous/cloudflare.config.ts) n’a pas cette liaison. Vérifier IP primaire, secours, IPv4/IPv6, autres utilisateurs et absence de repli partagé. Une sortie différente de celle attestée est refusée. Le [conteneur de calcul](https://developers.cloudflare.com/containers/configuration/outbound-traffic/) doit rester sans Internet ni interception.

## Publication en veille

`cf containers images list` ne montrait pas de candidat `dodash-paper-autonomous` ni de tailles exploitables. L’image locale amd64 fait 328 018 599 octets ; ce n’est pas la taille facturable du registre. La [limite de 50 GB par compte](https://developers.cloudflare.com/containers/platform/limits/#account-limits) ne prouve ni l’espace restant ni la gratuité. [Pas de calcul facturé pour une image préparée non démarrée](https://developers.cloudflare.com/containers/concepts/architecture/#starting-a-container) ; tarif distinct du registre non établi dans les pages consultées.

La configuration locale utilise encore la politique par défaut dépréciée avec `maxInstances: 1`. Selon le [guide de migration](https://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/), la politique est immuable après création. Avec `durable-object`, il faut une image nommée épinglée, choisir `standard-2` au démarrage et garantir l’unicité en code, y compris sur reprise. Ajouter seulement le paramètre de planification ne suffit pas. Ne pas introduire de démarrage dans la [version en veille](../../apps/agent/test/stop-autonomous/dormant.mjs).

## Vérification hors ligne

Depuis la racine : `pnpm --filter @dodash/models exec vitest run paper-stop-autonomous-egress.test.ts paper-stop-autonomous-release.test.ts` — **31 tests réussis**. Les [tests du quota](../../models/paper-stop-autonomous-egress.test.ts) vérifient notamment 1 008 admis, 1 009 refusé, allocation absente ou non vérifiée, coût inconnu, sortie différente et débit incertain conservé jusqu’au dernier départ possible (+499/+500 ms). Calculs recoupés avec les exports compilés de `STOP_DAY` et `autonomousEgressWeight` et une seconde arithmétique décimale indépendante. Ces tests n’établissent ni le prix contractuel ni la disponibilité d’une sortie réelle.
