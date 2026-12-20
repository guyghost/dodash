# Revue — Délai après un stop-loss (2026-12-20)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [protocole](paper-reentry.md).

- Le délai porte sur l’instant de décision et non le prochain remplissage. Le témoin général isole le coût d’opportunité d’une attente indifférenciée.
- Le seul marqueur de sortie ciblé est le motif réellement émis sur le produit, validé par le règlement et la dernière transaction. Aucune inférence par le signe du résultat ou par anticipation du futur. Une incohérence doit invalider la comparaison.
- Le modèle pur n’intervient que sur une entrée déjà filtrée. Pas de modification des flux déployables ni du cycle d’état. Les deux extrêmes de volatilité après stop ne comptent respectivement qu’une et deux observations rapides ; pas de variante ATR justifiée.
- L’heure est une borne descriptive déjà examinée. Les résultats sont exploratoires et sensibles à la concentration du 8 au 12 décembre.
