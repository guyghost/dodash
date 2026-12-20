# P2.0k — Part des gains conservée par C

**Les 29 stops suiveurs ont conservé 64,18 USD sur 89,64 USD de gains de référence.** Les 25,47 USD d’écart ne sont pas un bénéfice récupérable promis : impossible de connaître la meilleure clôture à l’avance. ETH représente 10,10 USD de cet écart, XRP 6,79, BTC 5,04 et SOL 3,54.

| Actif | Positions | Gain positif puis perte | Sommets USD | Gains conservés USD | Part conservée | Restitué USD |
|---|---:|---:|---:|---:|---:|---:|
| BTC | 31 | 4 | 69,89 | 52,57 | 75,2 % | 17,31 |
| ETH | 34 | 5 | 93,09 | 70,34 | 75,6 % | 22,75 |
| SOL | 27 | 5 | 90,06 | 79,60 | 88,4 % | 10,46 |
| XRP | 21 | 5 | 78,47 | 60,22 | 76,7 % | 18,24 |
| Ensemble | 113 | 19 | 331,51 | 262,74 | 79,3 % | 68,77 |

Le net de 119,85 USD inclut aussi les pertes de 142,88 USD. La restitution s’arrête à zéro pour éviter de compter une perte comme un gain abandonné. Sur les 19 retournements, 16 terminent par stop fixe, deux par retournement du marché directeur et un par stop prioritaire. Aucun ne termine par stop suiveur ordinaire.

| Sortie finale | Nombre | Restitué USD |
|---|---:|---:|
| Stop suiveur | 29 | 25,47 |
| Stop prioritaire pendant un ordre passif | 15 | 22,65 |
| Stop fixe | 35 | 18,06 |
| Retournement du marché directeur | 4 | 2,52 |
| Signal ordinaire | 23 | 0,08 |
| Prise de bénéfice | 7 | 0,00 |

## Méthode et limites

Pour chaque quantité signée, à chaque clôture de cinq minutes depuis l’exécution d’entrée incluse jusqu’avant la bougie de sortie, évaluer une liquidation théorique au marché (2 pb de glissement défavorable, 6 pb de commission, frais d’entrée réels). Le sommet est le maximum entre zéro, le meilleur de ces nets et le net réalisé. La part conservée divise la somme des nets réalisés positifs par la somme des sommets. Elle n’est ni le taux de réussite ni le rendement. `delta` mesure séparément l’écart positif entre meilleure clôture et net réalisé, pertes comprises.

Les mèches des seules bougies intérieures sont fournies à titre indicatif (`wick`, net hypothétique ou null), sans supposer un ordre des extrêmes intrabougie. Le moteur de protection utilise bien les extrêmes ; cette mesure descriptive aux clôtures ne le reproduit pas. Elle ne prouve pas qu’un autre ordre aurait été autorisé, notamment en présence d’un ordre en attente. Seul un rejeu intégral permet de comparer les distances. [Détail individuel](evidence-paper-atr-capture-2026-12-20.json) · [Motifs des sorties](paper-exit-cost-2026-12-20.md).

## Reproduction depuis la racine, dépendances construites, Node 22.23.3 et SWI-Prolog

```sh
set -e
out=$(mktemp)
node --input-type=module <<'JS' > "$out"
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
const root=new URL('./packages/backtest/',import.meta.url).href;
const hook=registerHooks({resolve(s,c,next){
 return next(c.parentURL?.startsWith(root)&&s.startsWith('.')&&s.endsWith('.js')?s.slice(0,-3)+'.ts':s,c);
}});
const {ABC_PROTOCOL}=await import('./models/dist/index.js');
const {replayAbcEconomic}=await import('./packages/backtest/scripts/parity-replay.ts');hook.deregister();
const {input,rows}=await replayAbcEconomic('C',ABC_PROTOCOL.arms.C.configHash);
const base=JSON.parse(readFileSync('docs/analysis/evidence-paper-asset-entry-2026-12-20.json'));
const c=base.arms.C,h=createHash('sha256');for(const row of rows)h.update(JSON.stringify(row)+'\n');const trace=h.digest('hex');
assert.equal(trace,c.traceHashes.replay);assert.equal(input.datasetHash,base.reference.datasetHash);assert.equal(rows.length,19196);
const {exits}=JSON.parse(readFileSync('docs/analysis/evidence-paper-exit-cost-2026-12-20.json'));
const grid=new Map(rows.map(r=>[r.productId+':'+r.closeAt,r]));
const trades=c.trades.map(t=>{
 const {productId:id,entryAt,exitAt,entryPrice,positionQuantity:q,key,pnl}=t;
 const e=exits.find(x=>x.key===key);assert.equal(e.at,exitAt);assert(Math.abs(pnl-e.net)<1e-8);
 const prices=input.candles[id],step=input.intervalMs,end=exitAt-exitAt%step;
 const at=time=>grid.get(id+':'+time);
 for(const [time,price] of [[entryAt,entryPrice],[exitAt,t.exitPrice]])assert(at(time-time%step).settlements.some(f=>f.outcome==='FILLED'&&f.executedAt===time&&f.price===price&&f.quantity===Math.abs(q)));
 const net=price=>{const fill=price*(1-Math.sign(q)*input.broker.slippageBps/10000);return q*(fill-entryPrice)-t.entryFee-Math.abs(q)*fill*input.broker.feeBps/10000};
 let best=-Infinity,peakAt,wick=null;
 for(let time=entryAt;time<end;time+=step){const r=at(time);assert.equal(r.positionQuantity,q);const bar=prices[(time-prices[0].start)/step-1];assert.equal(bar.start+step,time);
 const gain=net(bar.close);if(gain>best){best=gain;peakAt=time}
 if(time>entryAt)wick=Math.max(wick??-Infinity,net(q>0?bar.high:bar.low));}
 const peak=Math.max(0,pnl,best),held=Math.max(0,pnl);
 return {key,id,reason:e.reason,pnl,best,peakAt,wick,peak,held,giveback:peak-held,delta:Math.max(0,best-pnl)};
});
function sum(ts){const total=f=>ts.reduce((v,t)=>v+t[f],0);return {n:ts.length,positive:ts.filter(t=>t.peak>0).length,wins:ts.filter(t=>t.pnl>0).length,reversed:ts.filter(t=>t.best>0&&t.pnl<0).length,peak:total('peak'),held:total('held'),share:total('held')/total('peak'),giveback:total('giveback'),pnl:total('pnl'),better:ts.filter(t=>t.best>t.pnl).length}}
function groups(k){return Object.fromEntries(Object.entries(Object.groupBy(trades,t=>t[k])).map(([id,ts])=>[id,sum(ts)]))}
assert.equal(trades.length,113);assert(Math.abs(sum(trades).pnl-c.portfolio.pnl)<1e-7);
console.log(JSON.stringify({trace,total:sum(trades),products:groups('id'),reasons:groups('reason'),trades},null,2));
JS
cmp "$out" docs/analysis/evidence-paper-atr-capture-2026-12-20.json
```
