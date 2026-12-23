# P2.1k — Reprise du portefeuille C entre deux processus

23 décembre 2026 · [Modèle](../../models/paper-stop-restore.md) · [Revue](../../models/paper-stop-restore.review.md) · [Calcul continu de référence](paper-stop-container-retry-2026-12-23.md)

**Reprise locale conforme ; essai Cloudflare en échec avant la première sauvegarde.** [Preuves et journal](evidence-paper-stop-restore-2026-12-23.json). Aucun second démarrage distant, aucune conclusion de parité après reprise. Le service est privé et dormant.

## Méthode locale

Le premier processus calcule douze pas synthétiques et produit un instantané de 196 039 octets. Le second ne dispose ni du premier processus ni de son disque. Il restaure le livre C (quatre poches, capital, exposition, séries, positions et protections), le dernier lot et les 200 bougies brutes de raccordement par produit. Un seul pas supplémentaire produit le second instantané de 195 821 octets. Les empreintes de ces deux fichiers sont distinctes de celles des seuls livres.

Le calcul continu sert de témoin indépendant. La révision 12 protège uniquement SOL LONG (quantité 5,183766069736804, stop 165,1895926307038), la 13 est à plat. La comparaison porte sur les octets complets et pas seulement sur les positions finales. Les durées de calcul excluent le lancement des conteneurs et la persistance distante. L’émulation amd64 sur Mac ne prédit pas la vitesse de Cloudflare.

## Reproduction locale

Depuis la racine avec Node 22.23.3 et Docker, sans appel au marché :

```sh
set -eo pipefail
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-restore
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-collector-engine test/stop-container
d=$(mktemp -d)
node apps/agent/test/stop-container/context.mjs "$d/image" --restore
docker build --platform linux/amd64 --network none --provenance=false -t dodash-stop-local:restore "$d/image"
docker run --rm --platform linux/amd64 --network none --read-only --cap-drop ALL dodash-stop-local:restore --12 > "$d/12.json"
node -e 'process.stdout.write(require(process.argv[1]).snapshot)' "$d/12.json" | docker run -i --rm --platform linux/amd64 --network none --read-only --cap-drop ALL dodash-stop-local:restore --13 > "$d/13.json"
```

Ne pas ajouter de saut de ligne à l’instantané. Les sorties privées contiennent l’intégralité du portefeuille synthétique, contrairement au rapport.

- **V1** — `paper-stop-restore.test.ts` et `paper-stop-restore.machine.test.ts` : transitions, parité acteur/cœur, remplacement de l’acteur au point sûr, délais et refus après perte.
- **V2** — `paper-stop-collector-engine-restore.test.mjs` : deux processus, pas unique, refus des instantanés étrangers, tronqués ou altérés et du mauvais connecteur. Deux lancements Docker distincts sans réseau ni volume ont reproduit les instantanés natifs. Les routes HTTP internes ont également été testées en local avec le même paquet Node.
- **V3** — `restore-worker.test.mjs` : 19 cas dont synchronisation avant effet, restauration de copies SQLite, annulation atomique de SAVE_13, perte du POST, doublon, protection encore visible et refus HTTP. Les simulations substituent les étiquettes du runtime cible ; les calculs Docker utilisent réellement Linux x64 Node 22.23.3.

## V4 — Résultat distant et diagnostic

La nouvelle image a été vérifiée par empreinte, puis la version 2 a atteint 100 % avant armement. Le déploiement temporaire a précédé le créneau de 15:54 UTC de 1 315,362 s. Réception à 15:54:05,349, réservation à 05,575, démarrage demandé à 05,588 et disponibilité HTTP à 07,252. L’instance est redevenue inactive à 15:55:25. SQLite enregistre FAIL à 15:55:25,603, soit **80,028 s après réservation**. Cette durée n’est pas une mesure du calcul seul.

Le premier export immédiat était vide. Deux exports ultérieurs identiques (intégrité SQLite OK) contiennent `RESERVE_12 → FAIL`, aucune ligne `checkpoint`, révision publiée 0. Le Worker a signalé `RESTORE_ERROR`. La réservation est consommée : aucun renvoi ni RESET. Le témoin P2.1j reste identique octet pour octet. La fermeture à 15:55:56 UTC a retiré le Cron et PROBE_AT ; aucune URL, aucun domaine, zéro instance active et dates de mise à jour des 41 autres Workers inchangées.

En diagnostic local, l’injection des deux réponses Docker dans un Durable Object SQLite Miniflare (admission temporelle et transport simulés) a reproduit MATCH. Ce contrôle ne teste ni le transport Cloudflare réel ni la réponse effective du premier conteneur distant. Le code FAIL ne distingue pas un échec du calcul, une réponse incomplète, une validation rejetée ou une transaction annulée. Aucune divergence numérique n’est établie.

Prochaine étape proposée : distinguer ces phases par codes fermés et tailles, sans journaliser les corps ; tester la livraison complète avant arrêt du processus, puis soumettre un nouveau créneau à validation. Aucun ordre, aucune collecte de marché, aucune activation continue ou du 31 janvier.
