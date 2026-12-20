# Revue — Pilote expérimental A/B/C de sept jours hors études réservées (2026-12-20)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [modèle](paper-abc-experiment.md), sous réserve de validation humaine. Aucune mise en service autorisée par cette revue.

- Calendrier : une séparation des bases ne suffirait pas à préserver P1.1b. La fenêtre proposée commence son historique 7 h 20 après la fin de P1.6. La première lecture au plus tôt le 23 janvier à 00:06 UTC tombe après la dernière tentative de collecte du 22 à 15:55. Le dernier lot laisse 55 h 20 avant l’historique de février. Un démarrage en décembre ou un glissement automatique est exclu.
- Pureté : faire dépendre le calendrier du manifeste figé, jamais de la disponibilité du flux. Aucun remplacement silencieux des constantes de février. Les adaptateurs existants restent fermés aux identités étrangères, même si le pas économique est commun.
- Persistance : des réveils répétés de la commande ponctuelle ne constituent pas une campagne. Valider la reprise du dernier état durable, la perte d’accusé et l’arrêt sans écriture partielle. Isoler les observations de test et les journaux de surveillance.
- Comptabilité : la première clôture du 23 appartient à J1, celle du 24 à 00:00 termine J1. Utiliser des préfixes immuables et des variations de valeur, pas la somme des PnL cumulés ou la liquidation des positions. Les rapports ne modifient pas le moteur.
- Limites : sept jours peuvent produire peu de trades. Les rapports restent descriptifs ; aucune calibration, promotion ou inférence sur janvier. Pour une exécution ultérieure, figer le code et la cible, vérifier les six contrôles spécifiques et demander l’autorisation avant le 23 janvier à 00:00 UTC. Pas de relance du banc Cloudflare.
