# P2.0a — Quels actifs portent le résultat A/B/C ?

**SOL et ETH apportent 96,49 USD, soit 80,50 % du net de C.** BTC est la seule poche déficitaire de C. Le filtre SHORT améliore le portefeuille malgré une dégradation sur BTC. Le supplément de résultat du suivi ATR dépend, lui, d’une journée : sans la variation du 5 décembre, C est derrière B de 5,04 USD.

[Mesures par actif et par jour](evidence-paper-abc-assets-2026-12-20.json) · [Rejeu](../../packages/backtest/scripts/paper-abc-economic.mjs) · [Référence A/B](evidence-paper-short-entry-2026-12-19.json) · [Référence B/C](evidence-paper-atr-trailing-2026-12-19.json).

## 1. Net par actif et origine des écarts

Clôtures du 28 novembre 2026 à 21:35 au 15 décembre à 13:25 UTC, 4 799 par actif, 5 minutes. Même archive Hyperliquid et mêmes coûts pour trois portefeuilles distincts, chacun avec quatre poches de 10 000 USD. A = référence ; B = A sans entrée SHORT sur breakout seul ; C = B avec suivi ATR adaptatif. Résultats nets en USD, frais et glissement déjà inclus. Arrondis indépendants.

| Actif | A | B | C | Filtre B−A | ATR C−B | Total C−A |
|---|---:|---:|---:|---:|---:|---:|
| SOL | +23,45 | +36,89 | +52,15 | +13,44 | +15,26 | +28,70 |
| ETH | +13,33 | +35,67 | +44,34 | +22,33 | +8,67 | +31,00 |
| XRP | +22,23 | +25,84 | +24,45 | +3,62 | −1,39 | +2,22 |
| BTC | +9,20 | −1,40 | −1,08 | −10,60 | +0,31 | −10,29 |
| **Ensemble** | **+68,21** | **+97,00** | **+119,85** | **+28,79** | **+22,85** | **+51,64** |

- **SOL** dégage le meilleur net, la meilleure moyenne par trade et le plus petit recul dans C. **ETH** explique la plus grande partie de l’amélioration C−A en dollars. Ensemble ils apportent +59,71 USD sur les +51,64 USD d’amélioration, en compensant notamment BTC.
- **BTC** reste à +10,84 USD avant commissions dans C, mais paie 11,92 USD. Par rapport à A, les économies de commissions (5,02 USD) ne compensent pas le recul avant commissions (−15,31 USD). Le filtre écarte notamment 17 SHORT breakout historiquement gagnants **en agrégé** (+11,26 USD dans A), contrairement aux trois autres actifs. Voir le [diagnostic A0](paper-direction-2026-12-19.md). La différence B−A inclut aussi l’effet sur les occasions suivantes.
- **XRP** reste positif, mais son amélioration C−A repose sur les commissions économisées (+4,59 USD contre −2,37 USD avant commissions). Le suivi ATR n’améliore pas le filtre seul sur cette poche.

## 2. Risque et dépendance aux gains exceptionnels dans C

| Actif | Gagnants / clos | Net / trade | Frais | Recul max. | Net sans meilleur trade | Net sans meilleur jour | Net à +4 pb |
|---|---:|---:|---:|---:|---:|---:|---:|
| SOL | 20/27 | +1,93 | 6,62 | 0,0990 % | +43,29 | +28,24 | +40,27 |
| ETH | 25/34 | +1,30 | 11,17 | 0,1430 % | +38,03 | +27,10 | +27,83 |
| XRP | 11/21 | +1,16 | 6,13 | 0,1463 % | +13,17 | +8,41 | +14,43 |
| BTC | 16/31 | −0,03 | 11,92 | 0,3209 % | −9,16 | −13,96 | −16,09 |

Trois sensibilités **séparées**, sans recalcul des ordres. Meilleur jour propre à chaque actif, donc ne pas additionner cette colonne. Les variations journalières sont les changements de valeur marquée, pas seulement les sorties réalisées. Les bougies sont regroupées par date de début UTC : une clôture à minuit termine le jour précédent. Les 18 dates comprennent deux journées partielles. Le [stress de coûts](paper-abc-cost-2026-12-20.md) retire 4 points de base supplémentaires du notionnel exécuté, sans redéduire les frais. Les reculs sont mesurés par poche sur les clôtures, pas additionnés. C gagne 0,300 % sur 40 000 USD, avec 0,1507 % de recul maximal et 0,3590 % d’exposition brute moyenne. Ne pas annualiser ces chiffres.

## 3. Le suivi ATR améliore-t-il régulièrement le résultat ?

Pour chaque paire, retrancher **la même date** aux deux bras, tour à tour, et garder l’écart minimal. Aucun scénario n’enlève de bougie au moteur.

| Écart | Total | Meilleure date pour l’écart | Écart ce jour | Reste hors ce jour |
|---|---:|---|---:|---:|
| B−A | +28,79 | 4 déc. | +20,89 | +7,90 |
| C−B | +22,85 | 5 déc. | +27,89 | **−5,04** |
| C−A | +51,64 | 5 déc. | +25,17 | +26,47 |

Le 5 décembre, C gagne 42,92 USD et B 15,03 USD. SOL contribue à lui seul pour +20,88 USD à l’écart du jour. Sur le reste de la période, SOL reste bénéficiaire dans C mais fait 5,62 USD de moins que dans B. Le [rapprochement des entrées](paper-atr-trailing-2026-12-19.md) attribuait déjà 18,21 USD de l’écart C−B à trois LONG absents. Ce sont deux lectures du **même** résultat, non deux gains à additionner.

## 4. Première ventilation directionnelle de C

| Actif | LONG clos / net USD | SHORT clos / net USD |
|---|---:|---:|
| SOL | 18 / +37,36 | 9 / +14,79 |
| ETH | 23 / +39,04 | 11 / +5,30 |
| XRP | 14 / +31,14 | 7 / −6,69 |
| BTC | 23 / −2,90 | 8 / +1,82 |
| **Ensemble** | **78 / +104,64** | **35 / +15,22** |

**Priorité suivante :** distinguer sur BTC les LONG déficitaires des SHORT que le filtre a écartés, puis examiner les sept SHORT XRP conservés et les sorties SOL du 5 décembre. Ne pas retirer BTC, augmenter SOL ou faire d’exception au filtre sur ce seul échantillon, déjà utilisé pour sélectionner les variantes. L’[étude indépendante](paper-abc-holdout-2026-12-19.md) conserve ses quatre actifs et ses règles.

## Vérification hors ligne

Deux passes du rejeu économique, 19 196 lignes par bras et par passe, confrontées aux deux références figées. Pour les mesures additionnelles, chaque clôture de position est attribuée au signe de la quantité avant sortie ; son net est la variation du réalisé cumulé. Les traces se terminent à plat. La vérification ci-dessous relit les traces, recalcule les jours par les valeurs de fin de journée et compare aux sommes des variations à cinq minutes. Depuis la racine, dépendances compilées, Node 22.23.3 et SWI-Prolog local :

```sh
d=$(mktemp -d)
node packages/backtest/scripts/paper-abc-economic.mjs > "$d/replay.json" &&
node --input-type=module - "$d/replay.json" <<'JS'
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {ABC_PROTOCOL} from './models/dist/index.js';
const read=file=>JSON.parse(readFileSync(file));
const data=read('docs/analysis/evidence-paper-abc-assets-2026-12-20.json');
const {report,status}=read(process.argv[2]); assert.equal(status,'MATCH');
const root=new URL('./packages/backtest/',import.meta.url).href;
const hook=registerHooks({resolve(s,c,next){return next(c.parentURL?.startsWith(root)&&s.startsWith('.')&&s.endsWith('.js')?s.slice(0,-3)+'.ts':s,c)}});
const {replayAbcEconomic}=await import('./packages/backtest/scripts/parity-replay.ts');
hook.deregister();
const near=(a,b)=>assert(Math.abs(a-b)<5e-8);
const sum=a=>a.reduce((x,y)=>x+y,0);
for(const arm of ['A','B','C']){
  const [r,s]=report.filter(x=>x.arm===arm); assert.deepEqual({...r,pass:2},s);
  const a=data.arms[arm],{input,rows}=await replayAbcEconomic(arm,ABC_PROTOCOL.arms[arm].configHash);
  assert.equal(input.datasetHash,data.datasetHash); assert.equal(a.rows,rows.length);
  const hash=createHash('sha256');for(const x of rows)hash.update(JSON.stringify(x)+'\n');
  assert.equal(hash.digest('hex'),a.traceSha256); assert.equal(r.trace,a.traceSha256);
  for(const [id,p] of Object.entries(a.products)){
    for(const k of ['capital','pnl','fees','closed','wins','maxDrawdown','turnover','profitFactor'])assert.equal(p[k],r.byProduct[id][k]);
    const ends=new Map(),long=[],short=[]; let position=0,base=0,last=p.capital;
    for(const x of rows.filter(x=>x.productId===id)){
      ends.set(new Date(x.closeAt-input.intervalMs).toISOString().slice(0,10),x.equity);
      if(!position&&x.positionQuantity)base=x.realizedPnl;
      if(position&&!x.positionQuantity)(position>0?long:short).push(x.realizedPnl-base);
      position=x.positionQuantity;
    }
    assert.equal(position,0);assert.equal(ends.size,Object.keys(p.dailyEquityChange).length);
    for(const [day,v] of ends){near(v-last,p.dailyEquityChange[day]);last=v;}
    for(const [side,values] of Object.entries({long,short})){assert.equal(values.length,p[side].closed);near(sum(values),p[side].net);}
    near(p.pnl-Math.max(...long,...short),p.netWithoutBestTrade);near(p.pnl,sum(long)+sum(short));
  }
  near(a.net,r.pnl);near(a.net,sum(Object.values(a.products).map(p=>p.pnl)));
}
JS
```
