# Pilote C — qualification native sur Cloudflare, 29 décembre 2026

**V6-G2 : `MATCH`.** Le moteur natif a terminé 288 cycles synthétiques en 15 min 50,775 s sur l’horloge du contrôle. Deux lectures du journal confirment 1 152 décisions et six ventes simulées. Les deux objets sont `STOPPED`. Les deux Workers privés de qualification sont revenus en veille v6. **Le pilote de marché n’est pas lancé** : aucune lecture du marché, aucun ordre, aucune date réservée. [Mesures expurgées](evidence-paper-stop-autonomous-x64-receipts-2026-12-29.json) · [Modèle](../../models/paper-stop-autonomous-early.md) · [Revue](../../models/paper-stop-autonomous-early.review.md).

**Complément à 23:03 UTC.** La [comparaison distante des déclencheurs](paper-stop-autonomous-standby-2026-12-29.md) confirme que la programmation `45 13 29 12 *` est restée sur le contrôle v6, sans gestionnaire planifié dans le module de veille. Le propriétaire du banc n’a pas de Cron. Ne pas interpréter le repli comme une suppression de programmation.

**30 décembre.** [Cron retiré du contrôle v6](paper-stop-autonomous-cron-2026-12-30.md) sans redéploiement.

## V6-G2 — observations du 29 décembre, UTC

| Heure | Observation |
|---|---|
| 12:53:19 | Manifeste Linux amd64 déjà publié : 1 622 octets, sept couches, digest et contexte vérifiés. Aucune image envoyée. Garde indépendante prête avant publication. |
| 12:54:59 puis 12:55:41 | Propriétaire puis contrôle v5 à 100 % sur le banc existant. Versions, code, cartes, liaisons et identités vérifiés à 12:56:09,088, soit 48 min 50,912 s avant M. Un seul Cron sur le contrôle, `noRetry`. |
| 13:41:15 puis 13:43:00 | Nouvelle vérification des versions, des capacités et des objets ; deux flux privés connectés. |
| 13:45 | Un événement planifié dans la minute attendue. Ouvertures du contrôle à 13:45:09,307 et du propriétaire à 13:45:09,554. Un seul objet neuf par rôle, identifié dans les traces de la version exclusive. |
| 13:45:22,232 | Premier arrêt du moteur, quatre POST et quatre réponses. Le journal confirme le transfert après C1, avant C2. |
| 14:00:55,419 | Deuxième arrêt, 1 750 POST et 1 750 réponses cumulés. |
| 14:00:59,952 puis 14:01:00,082 | Troisième arrêt, moteur vide, aucun POST supplémentaire. Propriétaire puis contrôle enregistrés `STOPPED` sur leurs horloges respectives. Rapprochement par reçus, pas par ordre intermachines. |
| 14:01:44 | Deux contrôles consécutifs sans instance active ni en démarrage. Repli immédiat sans attendre les exports. |
| 14:01:58 puis 14:02:36 | Contrôle puis propriétaire v6 à 100 %. Vérifiés à 14:02:53,988 puis 14:03:38,922. Modules identiques à la veille v4, aucune cible annoncée, pas de route, liaison de service, observabilité temporaire ou gestionnaire planifié. `cf` 1.1.0 ne fournit pas de liste indépendante des Cron. |

**Traces.** Le flux direct du propriétaire est incomplet (970 événements). Ne pas l’utiliser seul. Requête temporaire `cf o11y telemetry query --preview`, restreinte par nom et identifiant de version de chaque Worker entre M − 1 s et le constat terminal + 5 s. Fenêtres de 60 s pour le propriétaire, 240 s pour le contrôle ; dédoublonnage par identifiant de trace `$metadata.id`. Les 5 601 et 887 événements uniques correspondent aux agrégats séparés, intervalle d’échantillonnage 1, aucun événement tronqué, toutes les lignes directes retrouvées. Un `qualify`, 1 768 `pulse` (884 échanges en deux appels), 885 `observe`, un `stop` côté objet, sans recompter la liaison. 288 alarmes du propriétaire et 884 du contrôle, aucun `X64_REFUSAL`. Les trois relevés du [témoin du port](../../apps/agent/test/stop-autonomous/x64-witness.mjs) sont cumulatifs, non additionnés.

**Instances.** Au plus une instance simultanée dans les 62 relevés ; `standard-4`, 4 vCPU, 12 288 Mio, 20 000 Mo, image attendue, Internet et SSH désactivés. La liste finale conserve l’échec antérieur et une ligne de la dernière instance vide `failed`, code 137. Le code seul n’explique pas la cause de l’arrêt. Cette liste n’est pas un compteur de démarrages. Le témoin confirme trois arrêts, dont le dernier sans requête économique. Les contrôles après repli confirment zéro instance active ou en démarrage. [Tarifs Cloudflare](https://developers.cloudflare.com/containers/platform/pricing/#vcpu-memory-and-disk) revérifiés le 29 décembre : 0,200520 USD pour 30 min à pleine charge avant franchises et frais annexes, pas une facture.

## Audit et conservation

Deux exports par identifiant après repli : namespace puis Worker et classe. Les copies sont identiques octet pour octet par rôle (58 818 560 et 16 384 octets). [Audit indépendant](../../apps/agent/test/stop-autonomous/x64-check.py) exécuté dans les deux ordres A/B puis B/A, versions et minute issues du déploiement, et non des bases : `MATCH`, `NOT_AUTHORIZED`. Relecture privée hors ligne :

```sh
python3 -B apps/agent/test/stop-autonomous/x64-check.py "$OWNER_A" "$OWNER_B" "$CONTROL_A" "$CONTROL_B" "$VERSIONS_JSON"
```

Le [rejeu](../../apps/agent/test/stop-autonomous/early-check.py) vérifie les reçus d’ouverture, de dernière pulsation et de clôture, le transfert C1, les budgets, 3 100 lignes de bougies, les comptes et les données utiles contre la référence. 2 797 événements, 2 796 accusés, `RECONCILED`, révision 288, état `ended / COMPLETE`, aucun propriétaire économique, effet en vol, veto ni alarme réelle ou virtuelle. Les deux phases terminales et les échéances nulles sont vérifiées dans chaque copie. Conserver les exports, traces et identifiants hors du dépôt.

Les quatre anciennes bases des [deux](paper-stop-autonomous-x64-2026-12-29.md) [échecs](paper-stop-autonomous-x64-isolation-2026-12-29.md) ont les mêmes empreintes avant et après. Trois Workers étrangers au paper avaient changé avant l’inventaire initial du jour depuis le précédent essai, sans référence au banc. Inventaire stable pendant cet essai : 45 Workers, 6 applications de calcul, 21 namespaces. Le service d’exploitation v7 reste en veille. À 14:05 UTC, les huit anciennes instances de calcul sont toujours inactives, les onze objets `TradingAgent` toujours présents et le dashboard toujours relié à l’agent. Aucune suppression, aucune modification du dashboard.

## V6-G1 — contrôles avant envoi

- Source `0d16594`. [Tests des profils](../../apps/agent/test/stop-autonomous/x64-stage.test.mjs) `V6-G1 / V6-D1` : unicité, mauvais rôle, générations v1 et d, substitutions de protocole ; [workerd](../../apps/agent/test/stop-autonomous/x64-workerd.test.mjs) : refus avant écriture, STOP répété, réouverture refusée et repli sur six bases sans sortie. [Profil EARLY](../../apps/agent/test/stop-autonomous/early-stage.test.mjs) : refus des identités du banc. Doubles compilations des six profils hors ligne puis des quatre profils x64 épinglés au registre, quatre simulations `--prebuilt`.
- `PAPER_EARLY_CROSS_CHECK=1 pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/early- test/stop-autonomous/x64 --maxWorkers=2` : 378 réussites, journée signée optionnelle ignorée. Dont V6-G1 3, V6-CF1 15, V6-R1/R2 55/3, V6-E1/E2 64/4 et V6-F1/F2 72/1. Tests Python `early-native-test.py`, `x64-check-test.py`, `early-closure-test.py` : 3 + 7 + 7 réussites.
- `pnpm check` et `pnpm test --concurrency=1 --env-mode=loose` en environnement nettoyé : 20/20 tâches, 5 255 tests Vitest réussis, 30 ignorés (1 930 modèles, 2 707 agent, 319 backtest réussis). Lint : deux avertissements CSS antérieurs. Analyse des secrets réussie. `pnpm audit --prod` signale encore 4 alertes faibles et 21 modérées.

## Étape suivante

L’accord pour l’essai unique est consommé. V6 ne couvre que cette image, ce profil et le chemin synthétique. Le [contrôle de déploiement](paper-stop-autonomous-deployment-2026-12-29.md) reste bloqué par `MISSING_TRUST`. Il faut [les douze identités publiques authentifiées](paper-stop-autonomous-handoff-2026-12-28.md#ce-qui-débloquerait-le-lancement), la supervision signée et le canal R2 isolé, puis la qualification V7 des versions définitives et l’admission du créneau sur accords distincts. Aucune clé privée dans le projet. Le [retrait](paper-stop-autonomous-retirement-2026-12-27.md#conditions-avant-retrait) attend une journée paper rapprochée et des cibles indépendantes des services encore utilisés.
