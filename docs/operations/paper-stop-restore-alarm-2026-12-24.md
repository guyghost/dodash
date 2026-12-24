# P2.1k3 — Reprise par alarme du Durable Object

24 décembre 2026 · [Modèle](../../models/paper-stop-restore.md) · [Revue](../../models/paper-stop-restore.review.md) · [Essai immédiat](paper-stop-restore-retry-2026-12-23.md)

**Verdict : MATCH.** Après un arrêt contrôlé, un nouveau processus Cloudflare a repris le portefeuille C et calculé une seule étape supplémentaire, sans intervention locale. Les deux sauvegardes sont identiques aux références natives, octet pour octet. [Preuves et chronologie](evidence-paper-stop-restore-alarm-2026-12-24.json).

## V10 — Essai privé sur Cloudflare

| Événement du 24 décembre (UTC) | Observation |
| --- | --- |
| 18:37:50,933 | Cron admis dans la minute de 18:37, après 22 min 31,867 s de marge de déploiement. |
| 18:38:40,274 | Arrêt confirmé après 12 étapes (46,809 s de calcul). Révision 12 : 196 039 octets. |
| 18:40:40,365 | Réveil admis 120,091 s après l’arrêt, soit 91 ms après l’échéance. La lecture de protection retrouve la position SOL et son stop. |
| 18:40:41,745 | Second processus prêt, 1,367 s après la demande de démarrage. |
| 18:40:46,763 | Révision 13 : 195 821 octets, aucune position ouverte. Calcul : 4,985 s. |
| 18:40:47,029 | Second arrêt confirmé, verdict MATCH. |

Deux exports SQLite espacés ont donné la même empreinte et le contrôle d’intégrité a réussi. Le rejeu des six événements par `resolvePaperStopRestore` reproduit chaque état enregistré et refuse une nouvelle réservation finale. Les identifiants des processus sont distincts et le parent de la révision 13 est l’empreinte de la 12. Les deux lectures de protection correspondent aux positions des livres. Les trois objets précédents restent identiques.

À 18:41:37 UTC, déploiement dormant terminé : aucun déclencheur, aucune URL, seule liaison `PROBE`. Aucune instance active, en démarrage ou en attente de placement ; les dates de modification des 41 autres Workers sont inchangées.

Cet essai ne détermine ni le délai minimal ni la cause certaine du refus précédent. Du réveil à l’enregistrement de la révision 13, il s’est écoulé **6,398 s**. Les deux lectures ponctuelles ne démontrent pas une surveillance des stops pendant l’arrêt ou le calcul. Aucun flux de marché ni ordre, aucune activation continue.

## Méthode

Le banc privé utilise la même image Linux amd64 Node 22.23.3 et le même plafond d’une instance. Le scénario économique synthétique reste daté du 23 décembre ; seule la fenêtre opérationnelle change. Le Cron du 24 décembre ne commande que le premier calcul. Le contrôleur synchronise le portefeuille, détruit le conteneur, enregistre STOPPED_12 et programme une alarme à l’heure de cet arrêt plus 120 secondes. Il rend ensuite la main sans retenir le processus Node.

La reprise exige l’objet `P2.1k-v3`, l’admission d’origine et la première livraison de l’alarme à l’échéance enregistrée, avec moins de 60 s de retard. Les [alarmes Cloudflare](https://developers.cloudflare.com/durable-objects/api/alarms/) peuvent être livrées plusieurs fois. Le journal reste la référence : aucune nouvelle réservation après une tentative incertaine. Une coupure avant programmation peut laisser le portefeuille hors ligne ; ce banc n’est pas un mécanisme général de haute disponibilité.

## Vérifications locales

- **V8** — `paper-stop-restore-wake.test.ts` : date, heure d’arrêt, fenêtre, métadonnées, refus des répétitions et preuve du portefeuille. L’ancien garde du 23 décembre reste inchangé pour les essais précédents.
- **V9** — `restore-worker.test.mjs`, « delayed durable restore » : remplacement d’acteur, échéance issue de l’arrêt effectif, absence de double envoi, échec de programmation, corruption et expiration pendant la synchronisation. Deux essais locaux sous Miniflare ont utilisé les réponses Docker conservées et une vraie alarme de 120 s. L’environnement d’admission et le transport du conteneur étaient simulés ; les alarmes et SQLite étaient ceux du runtime local.
