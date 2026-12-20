# Revue — Endurance synthétique du pilote A/B/C sur Cloudflare (2026-12-20)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [modèle P1.7f](paper-abc-endurance.md), sous réserve de validation humaine. F2 exige aussi l’accord de déploiement et le contrôle préalable du budget. Aucun changement de forfait, test sur 24 h ou lancement de C3 par cette revue.

- **Échantillon.** Douze heures simulées accélérées donnent assez de préfixes pour observer la croissance du journal, la divergence B/C et des lots sans opération. Elles ne valident pas un cron, un passage à minuit en cours de série, la disponibilité d’Hyperliquid, une éviction physique ou 28 jours de stabilité. Ne pas répéter les mêmes 144 résultats pour combler cette lacune.
- **Comparabilité.** Séparer oracle SWI, calcul Tau et adaptation du journal. L’oracle partage le moteur économique : il vérifie la parité, pas l’absence de défaut commun. C2 reste un contrôle figé. Le [JSON de démo](../apps/dashboard/src/abc/demo.json) doit conserver son SHA-256 `81d5279326ad5727cba28d965f20ae2d4e5d6c2577e1059d2407d7e15e2c669c`. Ne pas réutiliser la sonde à assertions fixes ni compter toutes les lignes à chaque tour. L’identité de version externe isole le journal compatible C2 du pilote.
- **Effets et reprise.** Un DO, un seul producteur, séquence déterminée par preuves durables, budget des essais distinct du curseur. L’horloge réelle ne fixe aucun prix. La sonde reste à la demande ; si le pilote disparaît, aucun réveil autonome. L’expiration bloque l’accès mais ne remplace pas la fermeture vérifiée. Garder les empreintes du rapport localement, prévoir la rétention de la base résiduelle dans le coût ; aucune suppression destructive implicite.
- **Mémoire.** L’observabilité C2 ne fournissait pas le pic de l’isolate. Ne pas inventer une marge à partir des 128 MB alloués. Rechercher une mesure distante exploitable avant F2, sinon signaler la lacune. Un test de parité peut réussir avec un verdict de capacité `INCOMPLETE`. Les limites internes de taille de ligne du [journal](../apps/agent/test/abc-lab/journal.ts) restent plus prudentes que les [limites publiques DO](https://developers.cloudflare.com/durable-objects/platform/limits/) ; ne pas les relever pour réussir le test.

## Ordres de grandeur avant mesure

[Mesures C2](../docs/operations/paper-abc-continuous-2026-12-19.md) : initialisation puis moyenne de deux lots seulement. Pour N lots, durée DO = 6,425 + (N−1) × 3,2625 secondes ; SQLite = 577 536 + (N−1) × 24 576 octets ; lectures = 62 + (N−1) × 83,5 ; écritures = 40 + (N−1) × 28,5. Ces lots comportaient tous des opérations et des vérifications spécifiques. Les reprises, la pause et les contrôles additionnels ne sont pas inclus dans cette base.

| Hypothèse | 144 lots | 8 064 lots |
|---|---:|---:|
| Durée active cumulée DO, hors attente | 473 s | 26 312 s |
| Durée tarifaire si hibernation possible entre appels | 60,5 GB-s | 3 368 GB-s |
| SQLite final | 3,90 Mio | 189,53 Mio |
| Écritures projetées | 4 116 | 229 836 |
| Part DO indicative, quotas déjà épuisés | 0,006 USD | 0,314 USD |

[Prix publics Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) consultés le 20 décembre 2026, scénario Paid au tarif marginal sans déduction : par million, 0,15 USD par million de requêtes, 12,50 USD par million de GB-s (secondes facturables × 0,128 GB), 0,001 USD par million de lectures et 1 USD par million d’écritures ; ajouter 0,20 USD/GB-mois en supposant le volume final conservé un mois entier. Un RPC par lot. Vérifier les lignes effectivement facturables et les frais de conservation au-delà du premier mois. En absence totale d’hibernation pendant 28 jours, la durée seule représenterait 309 658 GB-s, soit 3,87 USD avant franchises. Ce scénario suffit à montrer pourquoi additionner les temps CPU ne donne pas le coût.

Ces chiffres ne sont ni des plafonds ni une facture. La part marginale peut être nulle si les franchises partagées restent disponibles. Ajouter le [Worker frontal](https://developers.cloudflare.com/workers/platform/pricing/), les logs, les contrôles et les autres usages réels lors du chiffrage. Ne pas facturer deux fois le CPU DO comme CPU frontal. L’abonnement, les remises et les quotas restants du compte ne sont pas attestés par les pages publiques. En l’absence de preuve suffisante du budget F2, s’arrêter après F1.
