# Revue — Provenance des cycles et des exécutions paper (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** (avis technique sur [P0.3](paper-cycle-evidence.md) ; validation humaine requise avant modification de l’agent).

- **Pureté.** Le réducteur représente une projection d’audit du cycle existant, sans seconde machine de trading. Seule la coquille obtient le binding, calcule l’empreinte, génère l’identité de session et persiste les faits. Les chemins mono et portefeuille doivent partager le même constructeur de preuve.
- **CE1.** La version au démarrage de l’agent ne suffit pas. La disponibilité de `bindings.versionMetadata()` a été vérifiée localement, pas le contenu d’une instance déployée. Un fill confirmé sous A puis seulement rapproché sous B reste attribuable à A si sa décision et son origine sont aussi prouvées sous A. Une décision A exécutée sous B n’est pas un échantillon homogène. Ne pas réétiqueter les cycles existants.
- **CE2.** `checkpoint` fait un upsert et `persistPaperOrderOutcome` compare le JSON exact. L’enrichissement tardif casserait la reprise. Le stockage séparé doit préserver cette garde, capturer le stop de décision avant que `interpreter.ts` remplace la protection et lier le fill au premier UPDATE conditionnel de `dodash_orders`. La transaction de clôture seule arriverait trop tard en cas de panne après soumission.
- **CE3–CE4.** Le cas sans version n’est pas un échec du broker. Le refus d’écriture SQLite relève en revanche du chemin de persistance existant. La purge des issues ordinaires à partir de l’offset 400 peut supprimer une frontière de version : ne pas attester une période complète à travers ce trou. Les réponses publiques restent limitées à leurs projections actuelles.
- **Limites acceptées.** Le script analyse des exports fournis localement. Il ne garantit ni accès distant aux preuves ni disponibilité des bougies futures. L’archive historique garde 0/56 attribution et neuf stops inconnus. Pas de modification des campagnes, du broker partagé, des PnL journaliers ni du rejeu.
- **Suites séparées.** P0.4 exige encore les amendements et la revue d’activation de [paper-passive-order](paper-passive-order.review.md), dont réservations, arrêt et récupération. P0.5 exige PP6 sur un flux commun, pas seulement une comparaison à intentions fixes. P1.1 ne peut pas être lancé sur la seule base de cette revue.

## Revue de l’amendement du 2026-12-19 — P0.4

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** (avis technique subordonné à la validation humaine du [lot P0.4](paper-passive-order.review.md)).

- CE1–CE4 : maintenir le registre distinct des JSON métier. Le propriétaire du fill est la version de règlement, pas la version qui lit le journal.
- PR5 : conserver les deux auteurs en cas de changement et signaler le conflit. Tester la compatibilité des anciens exports et du validateur CLI.
