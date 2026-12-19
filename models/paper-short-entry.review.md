# Revue — Comparaison des entrées SHORT dans le banc de test A0 (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** dans le périmètre des trois simulations demandées, sans fonctionnalité de trading activable.

- Le verdict pur porte sur l’intention nette, non les signaux bruts ni le faux identifiant d’une sortie. L’allocateur des deux moteurs reçoit la quantité signée. Limiter le banc aux allocations mono-produit A0 ; refuser une quantité absente ou des intentions multiples.
- L’isolation dans Vitest permet de conserver marge et sizing. Un veto n’envoie pas de rejet au risque et ne produit pas d’ordre. Les clôtures et réductions prioritaires restent intactes. Aucun nouvel état ou effet durable.
- Le prédicat commun exige des tests directs en plus de la parité. Vérifier les contributeurs des entrées exécutées via l’ordre parent, les traces historiques et les omissions dans chaque moteur.
- Limites : une proposition omise n’aurait pas nécessairement été exécutée ; une entrée commune peut changer de taille. La fenêtre a servi à choisir les variantes. Toute transposition au runtime ou validation prospective relève d’une décision distincte.

## Revue de l’amendement du 2026-12-19 — P1.5e

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** de la comparaison demandée. Le prédicat de vente à plat ne touche pas la protection en position. Le contrôle reprend les empreintes du filtre seul ; les deux moteurs portent le stop uniquement après clôture. Le diagnostic des 15 minutes utilise une copie du portefeuille et le prix de clôture connu, sans réinjecter le résultat. Une sortie temporelle effective exigerait un modèle distinct ; ni réglage des seuils ni données prospectives.

## Revue de l’amendement du 2026-12-19 — extension expérimentale

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve d’accord humain. Voir la [revue dédiée](paper-abc-economic.review.md).
