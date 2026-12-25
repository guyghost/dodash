# Revue — Surveiller plusieurs positions pendant un même calcul de C (2026-12-25)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de l’accord humain.

- Le [modèle](paper-stop-portfolio.md) sépare deux responsabilités : une observation appartient à une position, la publication appartient au livre complet. Un unique jeton global pour les carnets laisserait la seconde position sans protection après la première sortie. Quatre publications séparées mélangeraient des décisions de risque incompatibles.
- Le relais existant reste seul juge de la profondeur et du prix. En cas de profondeur insuffisante, suspendre uniquement la piste concernée et interdire la publication, sans masquer les sorties possibles ailleurs. Conserver les preuves même si la livraison finale échoue.
- Les limites de la révision 14 sont des réservations. Elles doivent être exécutées par C avant la surveillance. L’absence de deux positions protégées à la révision suivante est un résultat à documenter, jamais une raison de fabriquer des entrées ou de relâcher les gardes.
- La machine reste pure. Journal, relance de l’acteur et moteur Node sont des effets isolés. Le banc ne modifie ni les signaux, ni le risque, ni la comptabilité de référence. Il ne valide pas les ordres encore en attente pendant une sortie, le règlement multi-position, le changement de jour ou le déploiement permanent. Ces décisions feront l’objet de revues séparées.
