# Revue — Reprise du portefeuille C après destruction du conteneur (2026-12-23)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** après validation humaine. Publication privée et essai distant à autoriser explicitement.

- Le modèle sépare les réservations, la preuve de sauvegarde et l’arrêt. Le cœur ne traite ni SQLite ni HTTP. Le calcul reste dans Node ; P2.1i et P2.1j doivent conserver leur API et leurs témoins.
- Les références fixes permettent de déceler une corruption, même accompagnée d’une empreinte recalculée. La seconde identité seule ne suffit pas : exiger un seul pas et le rattachement au livre durable. Le témoin à plat ne doit pas masquer une protection perdue prématurément.
- Un arrêt volontaire entre deux calculs prouve la reprise au point sauvegardé, pas la récupération automatique de toute panne. Une réponse incertaine impose un veto plutôt qu’un second envoi. Les réservations testées concernent le calcul synthétique, pas les requêtes Hyperliquid.
- Deux démarrages potentiellement facturés, sans simultanéité. Conserver le premier singleton et son image disponible. Si les prérequis, le budget de temps ou le contrôle privé manquent, ne pas armer. Une trace seule ne remplace pas l’export durable. Aucun engagement sur les performances financières ou la disponibilité continue.

## Revue de l’amendement du 2026-12-23 — P2.1k2

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** après validation humaine. Nouvelle publication et créneau à autoriser séparément de P2.1k.

- La fin de l’écriture HTTP côté Node ne garantit ni la réception ni la durabilité. Garder le serveur à usage unique vivant jusqu’à destruction évite de dépendre de la fermeture immédiate, sans modifier la machine économique. Si le contrôleur disparaît, l’échéance interne reste impérative.
- Les marqueurs doivent séparer émission, réception, contrôle et persistance, même si les journaux sont partiels. Le succès reste conditionné à l’export indépendant. Aucune hypothèse de panne ne vaut preuve.
- Même plafond facturable de deux démarrages successifs, aucune exposition publique ni requête de marché. Préserver les objets précédents, y compris le veto FAIL. Le banc de parité sans transfert de portefeuille reste inchangé.
