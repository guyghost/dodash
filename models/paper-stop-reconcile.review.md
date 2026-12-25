# Revue — Règlement unique du stop SOL et reprise comptable de C (2026-12-25)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de l’accord humain.

- Le [modèle](paper-stop-reconcile.md) sépare règlement économique, orchestration XState et preuve durable. Aucun modèle génératif dans la décision. Les calculs du courtier paper restent la référence et une seconde vérification contrôle les identités comptables.
- Invariant 1 : la sortie de référence 13 existe déjà. Repartir du cash de 12, non de 13 ; garder la commission d’entrée dans le coût moyen. Le contexte de marché de 13 ne permet pas de copier son PnL. La substitution est limitée à deux témoins épinglés sans autre activité économique.
- Invariant 2 : `receivedAt` ne peut pas être remplacé par le temps du créneau. Le chemin standard doit toujours rejeter ce décalage. Refuser une simple option de contournement : seul un adaptateur vérifiant le livre et la preuve complets peut présenter la reprise dédiée. Aucune modification du délai pour les autres consommateurs.
- La démonstration porte sur un pas après clôture, pas sur la reprise générale, la liquidité réelle ou une stratégie rentable. Un essai distant, d’autres produits, des ordres en attente ou un autre passage UTC nécessiteront une revue distincte.
