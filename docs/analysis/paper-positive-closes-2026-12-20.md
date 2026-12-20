# P2.0l — Combien de temps les 19 pertes ont-elles été positives ?

Sur les 41 pertes de C, 19 ont présenté au moins une clôture positive nette avant la bougie de sortie. Le meilleur gain médian de ces 19 positions est de 1,15 USD. Le maximum, 4,14 USD sur XRP, survient à l’exécution même, donc avant la première possibilité de resserrement.

| Actif | Positions | Somme des meilleurs gains nets USD | Net final USD |
|---|---:|---:|---:|
| BTC | 4 | 4,18 | −10,64 |
| ETH | 5 | 3,84 | −13,12 |
| SOL | 5 | 5,05 | −23,41 |
| XRP | 5 | 8,87 | −17,15 |
| Ensemble | 19 | 21,94 | −64,32 |

- Médiane de trois clôtures positives par position. La plus longue série par position atteint aussi trois clôtures en médiane, soit dix minutes entre le premier et le dernier point de cette série. Cinq positions ont au moins sept clôtures positives consécutives, espacées au total d’au moins 30 minutes. Le prix entre deux observations reste inconnu.
- Six positions n’ont qu’une clôture positive. Pour trois, c’est uniquement celle de l’exécution : il reste 16 cas avec au moins une clôture positive ultérieure. Une clôture éligible n’implique ni activation du seuil ni sortie au prix théorique.
- Estimation de liquidation MARKET aux clôtures identique au [diagnostic P2.0k](paper-atr-capture-2026-12-20.md), jamais utilisée pour choisir rétroactivement le sommet. `eligible` compte les clôtures positives postérieures à l’entrée sans ordre en attente et dont le stop pourrait être amélioré ; `maxEligibleAtr` mesure l’écart favorable maximal depuis le prix de revient en unités d’ATR courant sur ces seules clôtures.

## Reproduire les [113 chronologies résumées](evidence-paper-positive-closes-2026-12-20.json)

Depuis la racine, dépendances construites, Node 22.23.3 et SWI-Prolog. Contrôle du prix théorique d’équilibre, des exécutions, des maxima et des heures contre les preuves précédentes.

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
 const metrics=[];
 for(let time=entryAt;time<end;time+=step){const r=at(time);assert.equal(r.positionQuantity,q);const i=(time-prices[0].start)/step-1;const {close}=prices[i],atr=input.snapshots[id][i].atr;assert(atr>0);
 const n=net(close);const B=r.averagePrice/(q>0?(1-.0002)*(1-.0006):(1+.0002)*(1+.0006));assert(Math.abs(net(B))<1e-8);
 metrics.push({time,n,atrUnits:Math.sign(q)*(close-r.averagePrice)/atr,eligible:time>entryAt&&r.dueAt===null&&Math.sign(q)*(B-r.protection.stopLossPrice)>0});}
 const positives=metrics.filter(x=>x.n>0);let longest=0,run=0;
 for(const x of metrics){run=x.n>0?run+1:0;longest=Math.max(longest,run)}
 const best=metrics.reduce((a,b)=>b.n>a.n?b:a);const ref=JSON.parse(readFileSync('docs/analysis/evidence-paper-atr-capture-2026-12-20.json')).trades.find(t=>t.key===key);assert.equal(best.n,ref.best);assert.equal(best.time,ref.peakAt);
 const valid=positives.filter(x=>x.eligible);
 return {key,id,pnl,reason:e.reason,best:best.n,peakAt:best.time,positiveCloses:positives.length,longest,first:positives[0]?.time??null,last:positives.at(-1)?.time??null,postEntry:positives.filter(x=>x.time>entryAt).length,eligible:valid.length,maxEligibleAtr:valid.length?Math.max(...valid.map(x=>x.atrUnits)):null};
});
assert.equal(trades.length,113);assert.equal(trades.filter(t=>t.best>0&&t.pnl<0).length,19);
console.log(JSON.stringify({trace,trades},null,2));
JS
cmp "$out" docs/analysis/evidence-paper-positive-closes-2026-12-20.json
```
