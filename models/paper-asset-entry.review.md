# Revue — Diagnostic des entrées BTC et XRP dans le simulateur (2026-12-20)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [protocole](paper-asset-entry.md), sous réserve de validation humaine.

- Pureté : le filtre examine le produit, la position et l’ordre net déjà dimensionné. Ni horloge, ni performance future, ni ordre opposé reconstruit. L’interpréteur conserve la priorité des protections.
- Isolation : les politiques P1.5/P1.6 n’autorisent pas de sélection par actif. Ne pas étendre leur paramétrage ; une interception de test séparée est nécessaire car le banc existant fait partie de l’empreinte de janvier. Aucun changement des contrats déployables.
- Comparabilité : un seul facteur par alternative, témoin C et allocation synchronisée des quatre actifs. Rejouer plutôt que retrancher des pertes. La parité agent/miroir ne valide pas à elle seule un filtre commun : ajouter une matrice indépendante et vérifier les transactions exécutées.
- Limites : 17 SHORT BTC exclus dans la référence et sept SHORT XRP restants ne justifient pas de généralisation. Les sensibilités par jour et par coût restent comptables. Les hypothèses proviennent du même échantillon ; aucune décision de capital ou d’activation sur ces chiffres.
