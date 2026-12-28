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

1. **Recommandation : collecteur privé à IPv4 fixe exclusive**, hébergé en continu indépendamment du Mac. Le moteur, le journal, le superviseur et l’arrêt restent sur Cloudflare. Le collecteur ne connaît que deux types de lecture et les quatre actifs, jamais les ordres ou le portefeuille. Le Worker s’y connecte par [Workers VPC Service](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/) et Cloudflare Tunnel, sans URL publique. Vérification TLS complète et authentification du client. Ce service VPC est en [bêta](https://developers.cloudflare.com/workers-vpc/platform/limits/) ; le serveur et son IP ne sont ni provisionnés ni chiffrés. Le délai jusqu’au départ effectif du collecteur doit rester ≤ 500 ms, même après réservation durable. Mesurer ce point sur la cible avant tout pilote. Si l’hôte partage son IP, ne permet pas de borner les autres usages ou dépend du poste personnel, refuser.
2. **Alternative entièrement Cloudflare** : [IP dédiées Gateway](https://developers.cloudflare.com/cloudflare-one/traffic-controls/egress-policies/dedicated-egress-ips/), option Zero Trust Enterprise. Il faudrait vérifier les politiques et tous les chemins de secours, puis utiliser le `fetch` d’une [liaison VPC Network](https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/), pas le `fetch` global. Une adresse dédiée au compte n’est pas nécessairement réservée au pilote. Aucune option Enterprise présumée, aucun devis ni changement de forfait.
3. **Ne pas utiliser la sortie partagée par défaut** : [Hyperliquid](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits) mutualise 1 200 unités REST/minute par IP. Une requête qui réussit ne prouve pas une réservation. Le [modèle](../../models/paper-stop-autonomous-egress.ts) calcule 24 par première série de 201 bougies, 21 par paire, 2 par carnet. Réserve prudente : `4 × 24 + 48 × 2 = 192` par minute glissante, au plus 1 008 pour tous les autres usages ; somme des plafonds sur la journée : 162 444 unités. Une autre IP ou une réponse 429 doit arrêter le flux, pas le déplacer.

## Écart entre préparation et lancement

- Le [dossier privé](../../apps/agent/scripts/paper-stop-autonomous-release-admission.mjs) lie chaque pièce au manifeste, au défi, à la configuration et à la version. Le contenu `evidence` de la pièce `BUDGET` reste opaque : le contrôle de l’enveloppe ne prouve pas que le quota correspond à l’IP utilisée.
- Le [transport](../../apps/agent/scripts/paper-stop-autonomous-transport.mjs) et le [journal](../../apps/agent/test/stop-autonomous/journal-budget.mjs) acceptent séparément une allocation injectée. Le [banc](../../apps/agent/test/stop-autonomous/fixture.mjs) utilise `sim-egress` et le [runtime](../../apps/agent/test/stop-autonomous/runtime.mjs) exige un plan simulé. Leurs succès ne constituent pas une connexion exploitable. Le [lecteur](../../apps/agent/scripts/paper-stop-autonomous-market.mjs) date aujourd’hui l’appel direct ; avec un intermédiaire cette heure ne serait pas celle du départ vers Hyperliquid.
- Tests de référence : `pnpm --filter @dodash/models exec vitest run paper-stop-autonomous-egress.test.ts paper-stop-autonomous-release.test.ts` (31 réussis), `pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-autonomous-market.test.mjs scripts/paper-stop-autonomous-transport.test.mjs test/stop-autonomous/journal.test.mjs --maxWorkers=2` (79 réussis).

Avant exploitation : valider les preuves de route, de quota et de délai de bout en bout, contractualiser l’hébergement et le budget, qualifier l’accès réellement déployé puis le pilote séparément. Le [retrait des historiques](paper-stop-autonomous-retirement-2026-12-27.md) reste conditionnel.
