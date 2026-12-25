# Revue — Priorité de la clôture paper sur un calcul en vol (2026-12-25)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de l’accord humain.

- Le [modèle](paper-stop-interlock.md) réutilise le relais et isole les transitions des lectures SQLite, de l’horloge et du processus Node. La durée du calcul ne gouverne pas le stop.
- Invariant 1 : la révision C seule ne suffit pas, car une clôture peut intervenir sans nouvelle bougie. La génération invalide le calcul ; la transaction et l’unicité protègent aussi contre un acteur obsolète. Vérifier le rollback avant tout accusé de succès.
- Invariants 2–3 : aucune mutation des instantanés, aucune promotion des cadences passives. La sortie est une simulation de profondeur affichée, pas un prix garanti ni un règlement comptable. Une profondeur insuffisante bloque la projection au lieu de déclarer une fausse clôture.
- La révision 13 de la fixture est déjà à plat. Ce témoin seul masquerait une réouverture ; V1 et V2 doivent aussi injecter un résultat périmé maintenant la position. La barrière de livraison rend la course reproductible, pas la cadence réelle.
- Hors périmètre : disponibilité continue, déploiement, accès marché, réconciliation des quatre poches et reprise après clôture. Les vérifier séparément avant exploitation.
