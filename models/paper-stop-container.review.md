# Revue — Parité du moteur C dans Cloudflare Containers (2026-12-23)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** après accord humain ; publication et essai soumis à choix explicite.

- La projection pure compare les livres complets par empreinte et contrôle la protection, sans faire d’arithmétique financière dans workerd. Le moteur de référence reste inchangé.
- Le conteneur peut être interrompu ; décision d’admission et résultat doivent survivre dans le Durable Object. Refus de relance en cas d’incertitude, aucun accès Internet depuis le moteur.
- Le test local Linux amd64 est obligatoire avant publication. Une émulation locale ne qualifie pas les performances distantes. Les deux révisions ne remplacent pas une validation d’endurance.
- Le déclencheur privé est temporaire, sans entrée publique. L’instance peut consommer des ressources facturées au tarif du forfait existant. En l’absence de preuve ou de voie de contrôle sûre, conserver le refus fermé ; aucun contournement par une route publique ou une nouvelle souscription.
