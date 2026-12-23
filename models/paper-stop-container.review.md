# Revue — Parité du moteur C dans Cloudflare Containers (2026-12-23)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** après accord humain ; publication et essai soumis à choix explicite.

- La projection pure compare les livres complets par empreinte et contrôle la protection, sans faire d’arithmétique financière dans workerd. Le moteur de référence reste inchangé.
- Le conteneur peut être interrompu ; décision d’admission et résultat doivent survivre dans le Durable Object. Refus de relance en cas d’incertitude, aucun accès Internet depuis le moteur.
- Le test local Linux amd64 est obligatoire avant publication. Une émulation locale ne qualifie pas les performances distantes. Les deux révisions ne remplacent pas une validation d’endurance.
- Le déclencheur privé est temporaire, sans entrée publique. L’instance peut consommer des ressources facturées au tarif du forfait existant. En l’absence de preuve ou de voie de contrôle sûre, conserver le refus fermé ; aucun contournement par une route publique ou une nouvelle souscription.

## Revue de l’amendement du 2026-12-23 — P2.1j2

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** après validation humaine. Le nouvel essai distant requiert un accord distinct du premier créneau clos.

- La décision pure compare les deux horloges à la même minute configurée. Accepter un tick non aligné à la milliseconde n’étend pas la fenêtre et n’autorise pas un tick futur.
- Les traces distinguent décision, démarrage demandé, serveur disponible et preuve. Leur absence reste ambiguë. La machine et SQLite gardent le veto après perte ou doublon ; aucune migration ni modification du moteur.
- Le délai de propagation réduit le risque sans garantir la livraison. Une seule tentative potentiellement facturable, repli obligatoire et aucune déduction sur les performances financières.
