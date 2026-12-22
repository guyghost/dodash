# P2.1h — Quelle protection était disponible au départ ?

**Sur 1 448 lectures simulées, 34 partaient avant la première réponse de bougies du cycle.** Pour ces 17 renouvellements ETH/XRP, la protection disponible était celle de la révision précédente. Dans 32 cas le prix restait identique. Dans les deux autres, utiliser le prix prévu aurait introduit de l’information future.

| Produit, révision 31 | Stop disponible (révision 30) | Stop prévu, pas encore publié |
|---|---:|---:|
| ETH-USD | 2 369,525096 | 2 379,381664 |
| XRP-USD | 2,313989 | 2,323615 |

Les 1 414 autres départs retrouvent la révision prévue. Ce total comprend une réponse SOL indisponible, écartée sans nouvelle tentative. Aucun départ sans protection publiée. Les deux créneaux annulés dans [P2.1f](paper-stop-handoff-2026-12-22.md) restent hors décompte : aux instants théoriques d’envoi, la révocation de la révision 33 n’était pas publiée. La dernière protection connue était celle de la révision 32. Cela ne prouve pas qu’une position était encore détenue.

## Horloge et portée

Le [protocole](../../models/paper-stop-publication.md) combine le transport **simulé** de [P2.1g](paper-stop-autonomy-2026-12-22.md) avec le calcul **effectif** sur Node 22.23.3. Pour chaque lot, on attend la dernière des quatre réponses, puis on ajoute la somme des durées des indicateurs Tau, du pas C et du contrôle de parité, arrondie une seule fois au ms supérieur. Hors chargement du moteur, persistance et propagation distante.

Les 42 révisions exposées (12–13, 15–33, 225–226 et 228–246) reproduisent exactement les livres, décisions, opérations et omissions. Chaque bloc repart du livre vérifié précédent, sans précalcul des indicateurs suivants. Pour les 246 autres lots, les réponses sont vérifiées sans attribuer de durée de calcul.

| Durée sur les 42 révisions | Minimum | Médiane | Maximum |
|---|---:|---:|---:|
| Calcul local et contrôle | 1,163 s | 1,223 s | 1,343 s |
| Du réveil simulé à la publication | 2,131 s | 3,468 s | 4,422 s |

Le réveil intervient 60 s après la clôture. Les durées ci-dessus ne sont ni des délais garantis ni des mesures sur Cloudflare. SHA-256 du relevé : `67e664d86d82711988b4817e5c31c315c5d1b60a108f2c64993f71c5ba04a486`.

Les fichiers temporaires ont disparu lors d’une interruption après une première mesure. Les deux bases reconstruites ont retrouvé leurs empreintes SHA-256 initiales, respectivement `2ac893557b7b4bdda8cd771042cb2d0764f6d71bb7f6569ef94418f33dc59760` et `e7a3c89f9b9b688fefc3d749901b39f632ba494553fb8b8878044af1c2148b93`. Le [relevé conservé](evidence-paper-stop-publication-2026-12-22.json) correspond à la nouvelle mesure, pas à une moyenne des deux essais.

## Vérification

- **V1** — `models/paper-stop-publication.test.ts` : dernière réponse, ordre, doublons, délais, sens LONG/SHORT, égalité à la publication, révocation, réponse en vol ou absente et minuit exclusif.
- **V2** — `paper-stop-publication-source.test.mjs` et `paper-stop-publication.test.mjs` : lecture seule, journal incomplet, remplacement concurrent, propagation des livres, écart de parité, horloge et commandes invalides. Le mode `verify` recalcule le diagnostic à partir des durées fournies ; il ne certifie pas l’origine des mesures.
- **V3** — contrôle indépendant Python/SQLite : quatre produits par lot, maxima des réceptions, publication et protection à chaque départ, rapprochement des exceptions et des deux annulations avec le témoin P2.1f. Le test `V3: uses the same slot delays` contrôle les décalages de 14 et 33 ms.

## Reproduction hors ligne

Depuis la racine, avec les dépendances installées :

```sh
pnpm --filter @dodash/models build
d=$(mktemp -d)
s=apps/agent/scripts
node "$s/paper-stop-day.mjs" simulate "$d/day.sqlite" > "$d/day.json"
node "$s/paper-stop-autonomy.mjs" simulate "$d/day.sqlite" "$d/transport.sqlite" > "$d/transport.json"
e=docs/analysis/evidence-paper-stop-publication-2026-12-22.json
node "$s/paper-stop-publication.mjs" verify "$d/day.sqlite" "$d/transport.sqlite" "$e" > "$d/verified.json"
cmp "$e" "$d/verified.json"
node "$s/paper-stop-publication.mjs" measure "$d/day.sqlite" "$d/transport.sqlite" > "$d/new.json"
```

Une nouvelle mesure dépend de la machine. Ce diagnostic ne modifie ni le plan figé ni le collecteur actif. Aucun carnet réel, contact avec un stop ou gain financier n’est établi. Prochaine étape : lier l’envoi à la dernière publication durable et écarter les réponses périmées dans le collecteur, y compris après reprise. Une mise en service nécessitera une validation distincte.
