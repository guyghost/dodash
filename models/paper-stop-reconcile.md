# P2.1n — Règlement unique du stop SOL et reprise comptable de C

Statut : normatif (2026-12-25), sous réserve de validation humaine. Banc local synthétique uniquement.

## Constat

[P2.1m](../docs/operations/paper-stop-interlock-cloud-2026-12-25.md) a confirmé une sortie projetée au VWAP de 165 USD. Le [livre C](paper-abc-continuous.md) à la révision 13 contient déjà une clôture différente. Ne pas additionner ces deux règlements. Le prix moyen de la poche 12 inclut la commission d’entrée. Le contact est reçu à close13 + 30 ms, après la décision économique de référence à +1 ms mais avant sa publication simulée. La garde `coherentPocket` refuse normalement un dernier échange après close + 1 ms. Aucune antidatation.

## Résolution pure et effets

`resolveStopReconciliation(state,event)` et `paperStopReconciliationMachine` XState v5. La machine orchestre des preuves et des décisions fermées, sans I/O. La coquille Node 22 valide les empreintes des instantanés synthétiques P2.1k 12 et 13, rejoue les projections P2.1m, calcule le règlement par le courtier paper existant, persiste en SQLite et fait avancer le moteur. Nouvelle branche de simulation, jamais une réécriture du témoin.

1. `idle + RECONCILE` : exiger les références 12/13 épinglées, quatre poches synchrones BTC/ETH/SOL/XRP, aucun ordre en attente, SOL seule position LONG protégée à 12, à plat à 13. Rejouer le tuple exact de la branche et contrôler sortie, révision, génération, identité, quantité complète, stop, temps et VWAP. `control` sans contact → `settled` sur 13 intacte, aucun nouveau règlement. `crossing` → `settled` uniquement après validation du règlement. Preuve invalide → `failed`. Pour ces deux témoins exclusivement, le lot 13 est consommé ; aucune nouvelle décision sur cette bougie.
2. Pour `crossing`, construire un **nouveau** livre 13 à partir du contexte de marché validé de 13 et du capital de 12. Les trois poches sans activité conservent leurs données 13 après contrôle de neutralité économique. Remplacer intégralement le règlement SOL témoin, jamais le cumuler. Vente paper de la quantité 12 à 165, date `receivedAt`, commission taker 6 pb, aucun glissement supplémentaire. Vérifier `cash12 + quantité × VWAP − fraisSortie`, `réalisé12 + (VWAP − prixMoyen12) × quantité − fraisSortie`, frais cumulés et équité. Ne jamais soustraire à nouveau les frais d’entrée. Position, prix moyen et exposition à zéro ; protection, entrée et attente nulles. Conserver la marque 13, indicateurs, historique et fenêtre UTC ; recalculer le PnL journalier sur l’équité d’ouverture. Tolérance de vérification monétaire absolue 10⁻⁹ USD, aucune approximation d’identité ni arrondi de stockage.
3. SQLite : transaction synchrone de règlement, unicité par scénario + identité d’entrée (produit, sens, enteredAt), conserver événement, preuve, écriture de sortie éventuelle et instantané complet. Nouvelle présentation identique → `DUPLICATE` sans effet, même clé différente → `CONFLICT` sans remplacement. Erreur → rollback intégral. Rejouer et vérifier chaque ligne et la tête avant reprise ; aucune répétition d’un effet incertain. Journal incomplet ou altéré → refus fermé.
4. `settled + RESUME` → `ended` après un vrai pas C 14 dans un nouveau processus depuis SQLite. Bougie synthétique suivante par produit : OHLC égaux au dernier close, volume précédent, grille +300 000 ms ; recalcul causal des indicateurs. Pour la seule branche réconciliée, point d’entrée dédié et borné au premier pas, avec preuve vérifiée du règlement 13 et du livre exact, autorisant uniquement ce `lastTradeAt` SOL à +30 ms. Conserver ce temps pour le risque et le cooldown. Le chemin standard conserve le refus > +1 ms pour toutes ses entrées. Ne pas publier de résultat 14 sans quatre poches et une seule avance de grille. Échec de calcul → `failed`, `HALT` → `halted`, terminaux stables. RESET seulement par nouvelle base isolée. Aucun effet de réseau ni d’ordre externe.

## Invariants

1. Une seule sortie et un seul débit de frais de sortie dans la branche corrigée ; jamais de fusion de deux états financiers concurrents. Deux calculs depuis le même état validé reproduisent le même livre, sans double écriture.
2. Le témoin, les gardes ordinaires, le pilote, les collectes et Cloudflare ne changent pas. Ne pas généraliser à une autre position, à une limite en attente, à un changement de jour ou à une position courte. Aucun bénéfice de marché déduit de ces prix fictifs.

## Vérification requise

- V1 — modèle, acteur, témoins, erreurs de sens, prix, frais, quantité, temps, identité, profondeur et doublons. Contrôler séparément garde ordinaire et exception restreinte.
- V2 — SQLite, concurrence, rollback, corruption, redémarrage, reprise 14 identique au calcul direct, réintroduction d’une réponse obsolète et refus d’un livre non prouvé.
- V3 — deux répétitions locales, contrôle indépendant du solde, des frais, du PnL et des quatre poches, rapport français, non-régression des chemins historiques et suite globale. Aucun déploiement.
