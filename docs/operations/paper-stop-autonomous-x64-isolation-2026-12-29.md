# Pilote C — essai Cloudflare sur deux objets neufs, 29 décembre 2026

**V6-D2 en échec avant la première publication.** Le moteur a démarré et répondu une fois. La cinquième pulsation a été refusée (`PULSE_ACK`). Le journal démontre une grille synthétique vérifiée, mais **0 cycle terminé sur 288, 0 décision et 0 vente**. Les deux Workers sont revenus en veille, sans alarme ni instance active. Le pilote n’est pas lancé. [Mesures techniques expurgées](evidence-paper-stop-autonomous-x64-isolation-2026-12-29.json).

**Suite locale.** Le [nouvel échange de qualification](paper-stop-autonomous-pulse-2026-12-29.md) passe avec les décalages simulés et conserve le délai strict. Aucun nouvel essai distant.

## Chronologie UTC et dernier état prouvé

| Heure | Observation |
|---|---|
| 09:06:50,386 puis 09:07:27,629 | Publication du propriétaire puis du contrôle v3 à 100 %. Code, cartes, liaisons et identités vérifiés à 09:07:58,180, soit 1 441,820 s de marge. Un seul Cron sur le contrôle, `noRetry`. |
| 09:28:06,735 puis 09:30:00,008 | Inventaire revérifié puis deux flux privés prêts. Aucun événement observé avant la minute. |
| 09:32:13,289 puis 13,604 | Un seul `scheduled` observé. Ouverture SQLite du contrôle, puis du propriétaire. Une alarme du propriétaire, quatre du contrôle, cinq appels `pulse` et quatre `observe` sur l’objet propriétaire. Les traces de la liaison ne sont pas comptées une seconde fois. |
| 09:32:15,204 | Démarrage de l’instance au digest attendu : 4 vCPU, 12 288 Mio de mémoire, disque de 20 000 Mo. Le [témoin du port privé](../../apps/agent/test/stop-autonomous/x64-witness.mjs) compte un démarrage, un POST et une réponse HTTP 200. Ce n’est pas une preuve de décision valide. |
| 09:32:17,089 | Dernière pulsation enregistrée par le propriétaire. Le contrôle a pu appeler la suivante ; cela implique quatre tours acquittés. |
| 09:32:18,171 puis 18,456 | Premier refus `PULSE_ACK` côté propriétaire puis contrôle (horodatages de traces). Le contrôle enregistre `FAILED` à 18,501 après 5 212 ms. Le témoin confirme le moteur arrêté. |
| 09:32:36,730 | Fin observée et deux contrôles sans instance active ni en démarrage. La garde indépendante engage le repli sans attendre les exports. |

**Instance.** Les trois premières listes ne montrent aucune instance. Les relevés ultérieurs montrent une instance terminée, état `failed`, code 137, mis à jour à 09:32:18,265. Ce code ne distingue pas un arrêt forcé du conteneur pendant le veto d’un autre motif, notamment une pression mémoire. Ni panne mémoire ni ordre causal entre machines ne sont établis par ces heures.

**Journal.** Un seul identifiant d’objet par rôle dans les traces v3, distinct des identifiants v1. Après repli, export par namespace et identifiant puis par Worker, classe et identifiant : deux copies identiques par rôle (188 416 et 16 384 octets). Les deux objets sont `FAILED`, échéances à zéro et alarmes réelles absentes. Le [lecteur indépendant](../../apps/agent/test/stop-autonomous/signed-check.py) a vérifié la chaîne des dix événements des deux copies et les neuf accusés présents : `SIMULATE`, deux `WATCH`, `RESERVE`, quatre `RESULT` de 201 lignes chacun, `GRID_VERIFIED`, puis `STOP`. Aucun `CANDIDATE`, `PUBLISH` ou transfert. L’état économique est `halted`, sans propriétaire ni effet en vol. Le [veto durable](../../apps/agent/test/stop-autonomous/control.mjs) est `STOP` et le réveil virtuel est vide ; la tranche technique `release_slice` porte encore `RUNNING` et un identifiant. Ce vestige ne vaut pas processus actif ni clôture réussie. Ne pas reprendre ou modifier cette base. L’[audit complet](../../apps/agent/test/stop-autonomous/x64-check.py) rejette les quatre copies : `INVALID_JOURNAL`, `NOT_AUTHORIZED`.

**Repli.** Le contrôle v4 est en veille à 09:32:54,904 puis le propriétaire v4 à 09:33:27,593. Vérifications à 09:33:45,767 et 09:34:28,058 : versions exclusives, code de veille identique à v2, mêmes namespaces, sans liaison entre services, sans route, observabilité temporaire retirée, aucune cible annoncée, aucun gestionnaire planifié ni alarme dans les modules. `cf` 1.1.0 n’offre pas de liste indépendante des Cron. À 09:36:57,754, aucune instance active ou en démarrage ; chaque liste d’objets ne montre encore que v1, bien que les nouvelles bases soient lisibles par identifiant. Les deux bases v1 conservent leurs empreintes. Inventaire inchangé : 45 Workers, 6 applications, 21 namespaces. Service historique v7 intact. Cet accord est consommé.

## Diagnostic reproductible hors réseau

Le [propriétaire](../../apps/agent/test/stop-autonomous/early-worker.mjs) compare l’heure d’envoi du [contrôle](../../apps/agent/test/stop-autonomous/early-control-worker.mjs) à sa propre heure. Le contrôle exige en retour que l’heure du propriétaire soit comprise entre son envoi et sa réception. Une horloge distante peut sembler en avance même si le message est bien arrivé. `PULSE_ACK` couvre aussi les contrôles d’identité, de phase, de vie et de délai. Les traces ne contiennent pas les heures internes de cet échange : le décalage sur cible est **inconnu**.

Sur `f80f750`, avec les deux fabriques de qualification, deux [bases en mémoire](../../apps/agent/test/stop-autonomous/journal-node.mjs) et l’ouverture suspendue comme dans `duplicate alarm and pulse while busy…` du [test du propriétaire](../../apps/agent/test/stop-autonomous/early-worker.test.mjs), démarrer le contrôle, livrer l’alarme à +1 ms, puis trois réveils du contrôle à échéance avec horloges alignées. Au quatrième réveil, donc à la cinquième pulsation, faire varier uniquement l’heure du propriétaire, sans latence simulée :

| Propriétaire moins contrôle | Résultat avant arrêt manuel du témoin |
|---|---|
| 0 ms | `BUSY`, contrôle `RUNNING`, pas de refus. |
| −1 ms | `PULSE_ACK` des deux côtés, `FAILED`, ancienne pulsation conservée. Même signature que l’essai, pas une preuve de sa cause. |
| +1 ms | Pulsation écrite, puis refus `PULSE_ACK` par le contrôle et STOP du propriétaire. |

La prochaine correction proposée est de prouver la fraîcheur de l’échange sans ordonner deux horloges distantes. Conserver la borne stricte de deux secondes, l’arrêt indépendant et le refus des rejeux. Aucun nouvel essai automatique. Les [conditions d’exploitation V7](paper-stop-autonomous-handoff-2026-12-28.md#ce-qui-débloquerait-le-lancement), le candidat du 31 janvier et le [retrait conditionnel des anciens services](paper-stop-autonomous-retirement-2026-12-27.md) restent distincts.

## Ce qui distingue cet essai

Le [premier essai du 29 décembre](paper-stop-autonomous-x64-2026-12-29.md) s’est arrêté avant C1. Après le [correctif local](paper-stop-autonomous-alarm-2026-12-29.md), l’utilisateur a validé [P2.1z10d](../../models/paper-stop-autonomous-early.md) pour une nouvelle tentative synthétique unique sur le même banc privé, suivie de son repli. Aucun effet sur le pilote XState, aucune lecture de marché, signature d’exploitation, écriture R2, suppression ou prise d’ordre. Ce test n’est pas une journée de paper trading.

- Le [propriétaire](../../apps/agent/test/stop-autonomous/x64.mjs) et le [contrôle](../../apps/agent/test/stop-autonomous/x64-control.mjs) fixent chacun un nom neuf à la compilation. Le constructeur vérifie l’identité avant tout accès au stockage ou au moteur. Aucun choix d’objet par message. Les [services à double usage](../../apps/agent/test/stop-autonomous/early-stage.mjs) conservent leurs noms d’origine ; aucune clé de confiance dans ces essais hors publication.
- Versions v2 initiales privées et exclusives, un objet v1 en échec par namespace. Les exports par identifiant concordent avec les empreintes antérieures. L’image Linux amd64 d’origine est inchangée : manifeste de 1 622 octets relu directement par digest dans le registre, sept couches, utilisateur `node`, contexte identique. Aucun envoi d’image. Une seule `standard-4` simultanée, sans accès Internet ni SSH. [Estimation antérieure](paper-stop-autonomous-early-2026-12-28.md#ressources-et-suite-proposée) : 0,200520 USD pour 30 min à pleine charge avant franchises, hors frais annexes et stockage. Ce n’est ni un plafond ni une facture.

## Vérification locale V6-D1

Sources `f80f750`. Depuis la racine, après construction des dépendances :

```sh
pnpm --filter @dodash/models check
pnpm --filter @dodash/models test
pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/early- test/stop-autonomous/x64 --maxWorkers=2
python3 -B apps/agent/test/stop-autonomous/early-native-test.py
python3 -B apps/agent/test/stop-autonomous/x64-check-test.py
```

- [Compilation](../../apps/agent/test/stop-autonomous/x64-stage.test.mjs) `binds exactly one fresh identity…` pour les deux rôles : refus du mauvais rôle, de v1, des doublons et de la perte de garde. [Workerd](../../apps/agent/test/stop-autonomous/x64-workerd.test.mjs) `active profiles reject both v1 identities before writes…` et `real private pair denies HTTP…` : refus avant écriture sur les deux bases historiques simulées, empreintes stables, double STOP, non-réouverture, quatre objets après retour en veille et zéro sortie. Les tests de conservation ne remplacent pas la confrontation aux bases Cloudflare.
- 233 tests ciblés réussis, dont les 58 cas de confirmation V6-R et trois cas V6-D1 ; un test facultatif de journée signée V5 ignoré. Dix tests Python réussis. Deux assemblages de chaque profil avec référence fictive, dont les deux graphes à double usage. L’audit de dépendances de production signale 4 vulnérabilités faibles et 21 modérées, aucune élevée ou critique. Deux avertissements CSS antérieurs au lint.
- La régression après le correctif d’alarme a réussi (5 108 tests Vitest). Après isolation : `pnpm check` et `VITEST_MAX_WORKERS=2 pnpm test --concurrency=1 --env-mode=loose` en environnement nettoyé, 20/20 tâches chacun. 5 111 tests Vitest réussis dont 1 930 modèles, 2 563 agent et 319 backtest ; 29 ignorés. Biome ciblé et scan de secrets réussis. [Double compilation x64](../../apps/agent/test/stop-autonomous/x64-stage.mjs) avec référence réelle par digest puis quatre contrôles `--prebuilt --dry-run` avant envoi. Les preuves brutes, identifiants et sorties du CLI restent privés.
