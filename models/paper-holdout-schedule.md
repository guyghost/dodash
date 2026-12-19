# P1.6a — Capture locale des deux fenêtres de janvier

Statut : normatif (2026-12-19). Proposition soumise à validation. Aucun agent installé.

## Constat

[P1.1b](paper-breakout-holdout.md) et [P1.6](paper-abc-holdout.md) ont chacun besoin de 4 808 bougies sur une profondeur théorique de 5 000. Les 192 restantes ne représentent que 16 h. Le risque opérationnel est de manquer la capture, pas de différer le calcul du rapport. Automatiser uniquement la capture et sa relecture.

## Résolution pure

`resolvePaperHoldoutSchedule({study, now, archive, control}) → WAITING | INSPECT | CAPTURE | COMPLETE | EXPIRED | FAILED | HALTED`. Deux instances indépendantes : `BREAKOUT` et `ABC`. Utiliser `BREAKOUT_HOLDOUT.endAt` (5 janvier 2027) et `ABC_HOLDOUT.endAt` (22 janvier), 00:00 UTC. Aucun paramètre de date dans la CLI. Fin des tentatives automatiques à `endAt + (5000 − warmup − count) × intervalMs` exclu. Cette limite opérationnelle ne change pas les conditions de recevabilité d’une capture manuelle.

Machine XState par étude ; les acteurs réalisent les E/S. État durable de contrôle distinct des archives, écrit atomiquement sous verrou exclusif par étude. Aucun état d’agent de trading.

- `TICK` : horloge ou étude invalide → `failed`. Avant clôture → `waiting` sans accès à l’archive ni requête. Après clôture, relire le contrôle ; `failed` et `halted` restent stables. Sinon `inspecting` : interroger le chemin dédié, sans suivre de lien symbolique. Un lancement concurrent occupé retourne `BUSY` sans autre effet.
- `ARCHIVE_VALID` après relecture par le chargeur propre à l’étude → `complete`, même après l’échéance. `ARCHIVE_INVALID`, disparition ou changement du SHA déjà confirmé, erreur disque ou configuration incompatible → `failed`. Pas de remplacement, réparation ou suppression automatique. `ARCHIVE_ABSENT` sans succès antérieur → `expired` à partir de la limite, sinon `capturing`. Recontrôler l’horloge avant chaque tentative.
- `CAPTURE_WRITTEN` → `inspecting` pour vérification hors ligne obligatoire. `CAPTURE_CONFLICT` → réinspecter une fois, ne jamais recapturer dans le même réveil. `SOURCE_UNAVAILABLE` (transport, HTTP, réponse publique incomplète ou invalide avant création) → `waiting` jusqu’au prochain réveil. Aucune boucle immédiate. Ne pas classifier les erreurs par texte libre. `IO_FAILED` → `failed`. Après interruption, vérifier le verrou et l’archive avant tout nouvel appel ; verrou orphelin à traiter manuellement après vérification de l’absence de processus.
- `STOP` entre réveils → `halted` ; `RESET` explicite depuis `failed` ou `halted` → `waiting`, sans effacer preuve, empreinte de succès ou limite temporelle. `expired` interdit le réseau automatique mais permet de constater ultérieurement une archive manuelle valide. Une étude en échec ne bloque pas l’autre.

## Effets et invariants

1. Préparer un LaunchAgent utilisateur macOS facultatif : programme et chemins absolus, sans shell ni secret, `RunAtLoad` et réveil toutes les 300 s. L’horloge UTC du processus fait foi, pas le fuseau local. Pas de promesse de réveil du Mac. Installation, activation et désinstallation explicites hors tests. Pas de push ou tâche CI. Prévoir contrôle de disponibilité de Bun, du build et des chemins, procédure manuelle de secours et retrait après janvier.
2. Cibles identiques aux guides manuels : `~/dodash-holdout-20270105` et `~/dodash-abc-20270122`. Conserver les deux fichiers exacts de chaque archive, création exclusive, manifeste en dernier. Ne pas écrire dans les archives historiques. Aucun répertoire de simulation accepté comme preuve ; transport simulé isolé dans un répertoire temporaire.
3. Réutiliser les collecteurs et chargeurs dédiés, jamais de requête avant clôture, jamais de changement de bornes ou de source. Une seule archive admissible par étude. Journal local borné hors archive : étude, heure UTC, code fermé et empreinte si validée. Aucun corps de réponse ni identifiant. Statut consultable hors ligne.
4. Aucun lancement du comparateur, calcul de performance, ordre, accès à un compte, changement de campagne ou promotion. L’installation n’est pas un effet de la génération du fichier de configuration.

## Vérification requise

- V1 : bornes exactes des deux fenêtres, horloge invalide, réveil tardif, expiration et première étude expirée sans blocage de la seconde. Zéro réseau anticipé ou tardif.
- V2 : capture puis relecture, répétition sans deuxième appel, capture manuelle préexistante, concurrence, interruption après écriture, archive partielle, altération, cible liée et contrôle corrompu.
- V3 : transport indisponible puis retour au réveil suivant, erreur disque, arrêt, `RESET`, conservation des preuves. Aucune transition sur texte d’erreur.
- V4 : deux simulations complètes isolées, régression des chargeurs P1.1b et ABC, validation du plist généré et des chemins avec espaces, sans installation ni requête réelle.

## Amendement 2026-12-19 — extension expérimentale

Autoriser une coquille Cloudflare privée en alternative au Mac, sans changer la grille, les heures ni les décisions du planificateur. Jamais deux automatismes simultanés. Voir le [protocole](paper-holdout-cloud.md).
