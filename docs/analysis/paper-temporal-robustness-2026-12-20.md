# P2.0o — Les gains se répètent-ils dans le temps ?

**Conserver C comme référence.** Les 5 et 6 décembre apportent 81,76 USD, soit 68,2 % de son bénéfice. Les deux variantes limitent certaines pertes mais aucune ne change le signe d'une seule journée complète. Leur avantage reste à confirmer sur de nouvelles données.

## Comparaison à dates identiques

Bénéfices nets en USD pour 40 000 USD fictifs par portefeuille. Les [réentrées](evidence-paper-reentry-2026-12-20.json) et la [confluence](evidence-paper-confluence-2026-12-20.json) ont la même référence C : paramètres, empreintes des trajectoires, portefeuille, variations quotidiennes et transactions économiques identiques. Les expériences sont séparées, pas combinées. Les deux rapports indiquent deux passes et la concordance agent/simulateur sur 19 196 observations par configuration. Cette étude réutilise leurs résultats, sans nouveau réglage ni rejeu.

| Période 2026, bornes incluses | C | STOP_60 | REQUIRE_SURVIVOR |
|---|---:|---:|---:|
| 29 nov. – 2 déc. | 31,63 | 31,63 | 28,90 |
| 3 – 6 déc. | 84,11 | 84,11 | 84,10 |
| 7 – 10 déc. | 13,10 | 21,83 | 16,32 |
| 11 – 14 déc. | −17,10 | −17,13 | −13,36 |
| **8 premiers jours complets** | **115,74** | **115,74** | **112,99** |
| **8 derniers jours complets** | **−4,00** | **4,70** | **2,96** |
| 16 jours complets | 111,74 | 120,44 | 115,95 |
| Historique avec dates partielles | 119,85 | 127,11 | 124,06 |

Les trois portefeuilles gagnent 11 jours et perdent les 5 mêmes jours. Sur les 13 fenêtres glissantes de quatre jours complets, les neuf premières sont positives et les quatre dernières négatives pour tous. La pire est celle du 10 au 13 décembre : −32,97 / −30,52 / −32,97 USD. Les fenêtres se recouvrent : ce ne sont pas 13 essais indépendants. Les découpages décrivent l'échantillon déjà utilisé pour sélectionner les candidats.

## Sensibilité à quelques gains

| Historique entier, sauf indication | C | STOP_60 | REQUIRE_SURVIVOR |
|---|---:|---:|---:|
| Sans la meilleure transaction | 108,57 | 115,83 | 112,78 |
| Sans les trois meilleures transactions | 88,63 | 95,89 | 92,85 |
| Sans la meilleure journée | 76,93 | 84,19 | 81,15 |
| Sans les 5 et 6 décembre | 38,09 | 45,35 | 42,31 |
| Sans les trois meilleures journées | 17,13 | 24,38 | 18,90 |
| Seulement du 8 au 12 décembre | −28,54 | −19,85 | −26,29 |
| Hors 8–12 décembre | 148,40 | 146,95 | 150,35 |

Chaque ligne retranche des résultats observés, sans recalcul de taille, réentrée ou trajectoire. Le classement des gains est propre à chaque portefeuille. Une transaction est comptée sur toute sa durée ; une journée agrège les variations d'équité, positions ouvertes comprises. Les deux mesures ne sont pas additives. Les calculs précèdent l'arrondi.

- [STOP_60](paper-reentry-2026-12-20.md) : +7,26 USD contre C, mais +1,01 hors 8 décembre, sa meilleure journée **relative**. Hors 8–12 décembre, l'écart de −1,44 provient entièrement du 15, journée partielle. Sur les seules dates complètes restantes, l'écart est nul. Le bénéfice observé tient donc à la réduction des pertes sur une période précise.
- [REQUIRE_SURVIVOR](paper-confluence-2026-12-20.md) : +4,21 USD contre C, mais +0,48 hors 14 décembre. Hors 8–12 décembre, l'écart reste de +1,95. Le filtre coûte 2,75 USD sur la première moitié et rapporte 6,96 sur la seconde.

## Détail quotidien

Date UTC d'ouverture de la bougie de cinq minutes, sans remise à zéro du portefeuille. Après 200 bougies d'échauffement, le 28 novembre commence à 21:30 (30 bougies par actif) et le 15 décembre s'arrête à la clôture de 13:25 (161). Ces deux dates sont exclues des blocs, moitiés et fenêtres glissantes.

| Date | C | STOP_60 | REQUIRE_SURVIVOR |
|---|---:|---:|---:|
| 2026-11-28 | 0,00 | 0,00 | 0,00 |
| 2026-11-29 | 7,43 | 7,43 | 4,69 |
| 2026-11-30 | 18,55 | 18,55 | 18,55 |
| 2026-12-01 | 4,30 | 4,30 | 4,30 |
| 2026-12-02 | 1,35 | 1,35 | 1,35 |
| 2026-12-03 | 6,76 | 6,76 | 6,75 |
| 2026-12-04 | -4,41 | -4,41 | -4,41 |
| 2026-12-05 | 42,92 | 42,92 | 42,91 |
| 2026-12-06 | 38,84 | 38,84 | 38,84 |
| 2026-12-07 | 12,30 | 12,30 | 13,27 |
| 2026-12-08 | -8,20 | -1,96 | -8,39 |
| 2026-12-09 | 20,97 | 20,97 | 23,41 |
| 2026-12-10 | -11,97 | -9,49 | -11,97 |
| 2026-12-11 | -18,92 | -15,37 | -18,93 |
| 2026-12-12 | -10,41 | -14,00 | -10,41 |
| 2026-12-13 | 8,34 | 8,34 | 8,34 |
| 2026-12-14 | 3,90 | 3,90 | 7,64 |
| 2026-12-15 | 8,11 | 6,67 | 8,11 |

## Validation indépendante : inventaire local au 20 décembre 2026

Une seule [archive Hyperliquid compatible](evidence-paper-optimization-2026-12-15/datasets-manifest.json) identifiée localement : 4 999 bougies de cinq minutes pour chacun des quatre actifs, déjà exploitées. Les séries 15 min, horaires et quotidiennes ne permettent pas de retrouver les décisions intermédiaires. Les séries Coinbase, captures de sessions d'octobre, courbes d'équité et rapports dérivés ne fournissent pas une deuxième série synchronisée comparable.

Les fenêtres réservées [breakout](paper-breakout-holdout-2026-12-19.md) du 20 décembre au 5 janvier et [A/B/C](paper-abc-holdout-2026-12-19.md) du 6 au 22 janvier 2027 (fins exclues, UTC) ne testent pas ces deux variantes. Aucune donnée prospective consultée. Prévoir séparément, avant observation, une fenêtre ultérieure avec règles, coûts, critères de comparaison et traitement des données manquantes fixés à l'avance. Ne pas choisir la période après examen de ses résultats.

## Reproduction hors ligne

Depuis la racine, avec Python 3 sans optimisation. Comparer la sortie aux [résultats détaillés](evidence-paper-temporal-robustness-2026-12-20.json). Les clés des périodes indiquent leur premier jour.

```sh
python3 - <<'PY'
from pathlib import Path
import json, hashlib, datetime as dt, collections, math
root = Path('docs/analysis')
def load(name):
    return json.loads((root/f'evidence-paper-{name}-2026-12-20.json').read_bytes())
r,s = map(load, ['reentry','confluence'])
ref = r['reference']
assert r['passes']==s['passes']==2 and ref==s['reference']
c = r['arms']['C']
for k in ['traceHashes','days','portfolio','configHash','compared','parity']:
    assert c[k]==s['arms']['C'][k]
def ledger(a):
    return sorted((t['key'],t['pnl'],t['closed'],t['base']) for t in a['trades'])
assert ledger(c)==ledger(s['arms']['C'])
raw = (root/'evidence-paper-optimization-2026-12-15/candles-5m.json').read_bytes()
assert hashlib.sha256(raw).hexdigest()==ref['datasetHash']
starts = [ref['firstClose']+(i-1)*ref['intervalMs'] for i in range(ref['count'])]
for p in ref['products']:
    assert [b['start'] for b in json.loads(raw)['products'][p][200:]]==starts
counts = collections.Counter(dt.datetime.fromtimestamp(t/1000,dt.timezone.utc).date().isoformat() for t in starts)
full = [d for d,n in counts.items() if n==288]
assert list(counts.values())==[30]+[288]*16+[161]
out = dict(reference=ref, candlesPerProduct=counts, arms={})
for name,a in [('C',c),('STOP_60',r['arms']['STOP_60']),('REQUIRE_SURVIVOR',s['arms']['REQUIRE_SURVIVOR'])]:
    assert a['parity']=='MATCH' and a['compared']==19196
    days=a['days']; net=a['portfolio']['pnl']
    assert list(days)==list(counts) and all(t['closed'] for t in a['trades'])
    trades=sorted(a['trades'],key=lambda t:-t['pnl'])
    assert len(trades)==a['portfolio']['closed']==len({t['key'] for t in trades})
    for v in [sum(days.values()),sum(t['pnl'] for t in trades)]:
        assert abs(v-net)<1e-7
    def total(ds): return math.fsum(days[d] for d in ds)
    def windows(n,step): return {full[i]:total(full[i:i+n]) for i in range(0,17-n,step)}
    delta={d:days[d]-c['days'][d] for d in days}
    best=max(delta,key=delta.get) if name!='C' else None
    out['arms'][name]=dict(days=days,net=net,complete=total(full),positive=sum(days[d]>0 for d in full),negative=sum(days[d]<0 for d in full),halves=windows(8,8),blocks=windows(4,4),rolling=windows(4,1),stress=total(full[9:14]),outsideStress=net-total(full[9:14]),withoutDec56=net-total(full[6:8]),withoutBestDays=[net-sum(sorted(days.values(),reverse=True)[:n]) for n in (1,2,3)],topTrades=trades[:3],withoutBestTrades=[net-sum(t['pnl'] for t in trades[:n]) for n in (1,3)],delta=delta,bestDeltaDay=best,deltaWithoutBest=net-c['portfolio']['pnl']-delta[best] if best else None)
print(json.dumps(out,indent=2))
PY
```
