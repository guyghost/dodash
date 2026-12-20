# P2.0g — Le régime à l’entrée explique-t-il les stop-loss ?

**Ne pas durcir la confirmation directionnelle de C.** Les positions dans le sens de la tendance gagnent plus en moyenne, mais 24 sur 79 finissent en stop-loss (30,4 %), contre 11 sur 34 sans tendance confirmée (32,4 %). Du 8 au 12 décembre, même les entrées confirmées perdent de l’argent. Le phénomène est particulièrement marqué sur les LONG BTC.

[Données et indicateurs des 121 ordres](evidence-paper-entry-regimes-2026-12-20.json) · [Coûts et ATR](paper-entry-cost-2026-12-20.md) · [Diagnostic des 35 stops](paper-stop-diagnostic-2026-12-20.md)

## Ce que mesure la comparaison

Archive du 28 novembre au 15 décembre 2026 UTC, portefeuille C de 40 000 USD fictifs. Le [prédicat existant](../../models/paper-breakout-regime.ts) classe chaque actif à la clôture qui déclenche l’ordre, **avant** la bougie de règlement. Parmi 19 196 observations à cinq minutes :

- 5 752 haussières : DI+ > 1,25 × DI−, force de tendance ≥ 20, EMA rapide ≥ EMA lente ;
- 6 428 baissières : DI− > 1,2 × DI+, force ≥ 15, EMA rapide < EMA lente ;
- 7 016 neutres : aucune confirmation. Cela inclut les transitions et ne prouve pas que le marché soit latéral.

La [politique d’entrée](../../models/paper-signal-policy.ts) exclut déjà le sens opposé. Aucun des 121 ordres admis ne va contre la tendance locale ; on ne peut donc pas mesurer ici le résultat d’une entrée à contre-tendance. Huit ordres expirent. Les 113 positions restantes sont comptées une fois, au jour UTC de décision, résultat final net des deux commissions et du glissement. Seul `PAPER_STOP_LOSS` compte comme stop. Aucun changement de règle ni de taille simulé.

## Direction et volatilité

| Régime local et sens | Ordres | Exécutés | Gains | Stops | Net USD | Net à +4 pb par exécution |
|---|---:|---:|---:|---:|---:|---:|
| Haussier, LONG | 64 | 63 | 43 | 18 | +91,25 | +57,09 |
| Baissier, SHORT | 18 | 16 | 9 | 6 | +9,11 | +2,35 |
| Neutre, LONG | 16 | 15 | 8 | 5 | +13,39 | +7,31 |
| Neutre, SHORT | 23 | 19 | 12 | 6 | +6,10 | −0,32 |
| **Ensemble** | **121** | **113** | **72** | **35** | **+119,85** | **+66,43** |

Les groupes n’ont pas le même poids. Net moyen par position : 1,27 USD avec confirmation contre 0,57 sans. Les entrées neutres apportent 19,49 USD, encore 7,68 sans leur meilleure date. Leur retrait n’est pas un gain mécanique. Le [rejeu P1.2](paper-breakout-regime-2026-12-19.md) avait déjà observé un manque à gagner sur un autre portefeuille, A0, en exigeant la confirmation pour breakout.

| ATR avant ordre, en pb du prix limite | Confirmé : positions / net USD | Neutre : positions / net USD |
|---|---:|---:|
| 9 à < 18 | 9 / −9,81 | 3 / +2,00 |
| 18 à < 36 | 42 / +34,83 | 22 / −1,72 |
| ≥ 36 | 28 / +75,34 | 9 / +19,20 |

Aucun ordre sous 9 pb. Les classes reprennent le budget de coût P2.0c. Le groupe confirmé de faible amplitude redevient positif (+5,94 USD) sans sa pire date. Dans la classe haute, les deux groupes sont bénéficiaires. L’ATR indique une amplitude, pas un rendement attendu.

## Pourquoi une confirmation supplémentaire ne suffit pas

| Décisions d’entrée | Avec confirmation : stops / exécutés, net USD | Neutre : stops / exécutés, net USD |
|---|---:|---:|
| 8–12 décembre inclus | 16/32, −18,67 | 6/10, −9,88 |
| Autres dates | 8/47, +119,03 | 5/24, +29,37 |

La période a été identifiée **après** observation des pertes, pas réservée pour validation. Elle concentre 22 stops sur 42 positions (52,4 %), contre 13 sur 71 (18,3 %) ailleurs. Du 8 au 12, les taux de stop sont aussi plus élevés dans chacune des trois classes d’ATR : 4/7 contre 1/5, 14/26 contre 9/38 et 4/9 contre 3/28. La composition en actifs et en stratégies change aussi.

- **BTC LONG** : 17 des 23 entrées et 11 des 12 stops de ce groupe tombent dans cette période (−21,14 USD, contre +18,24 ailleurs). Les 20 entrées haussières donnent −4,57 USD et les trois neutres +1,67. Le défaut de confirmation n’explique pas le déficit.
- **XRP SHORT** : les deux entrées neutres sont du 30 novembre et perdent ensemble 6,88 USD. Les cinq entrées baissières rapportent 0,20 USD, mais perdent 6,33 sans leur meilleure date. Aucun des sept SHORT XRP ne fait partie de la concentration du 8 au 12 décembre. Ce ne sont pas les mêmes épisodes.
- **Contexte BTC pour ETH, SOL et XRP** : sur les 82 positions, 49 dans le sens du régime BTC à la même clôture donnent +84,12 USD, 28 neutres +34,55 et cinq opposées +2,27. Ce rapprochement descriptif ne suppose pas que l’agent ait effectivement reçu ce régime ni qu’un nouveau veto BTC soit utile.

## Vérification exploratoire : tendance déjà présente cinq minutes avant ?

Comparaison ajoutée après la première lecture, sans décaler l’ordre. Parmi les 79 entrées confirmées, 41 avaient déjà la même tendance sur la bougie précédente (12 stops, +59,53 USD) et 38 viennent de la confirmer (12 stops, +40,83). **Les 41 confirmations persistantes sont toutes des breakouts seuls.** La comparaison mélange donc stratégie et ancienneté du régime. Dans la période difficile, 10 des 19 entrées persistantes finissent en stop et le groupe perd 16,11 USD. Sur les seuls LONG BTC, les 15 entrées persistantes perdent 8,00 USD, contre un gain de 3,43 sur les cinq nouvelles confirmations.

**Suite proposée :** étudier sur tous les breakouts LONG la distance au niveau franchi et le retour éventuel dans le canal. Séparer les mesures connues avant entrée des mouvements postérieurs. Ne pas convertir le calendrier ni les résultats de sortie en critères d’admission. Aucun ajustement sur cette seule archive.

## Reproduction hors ligne

Depuis la racine, dépendances compilées, Node 22.23.3 et SWI-Prolog. Deux rejeux doivent produire le même fichier. Chaque ordre est associé à son instantané local et à celui de la clôture précédente avant la jointure avec les résultats de P2.0b/c/d. Les valeurs `withoutBest` et `withoutWorst` excluent la meilleure ou la pire date d’entrée de chaque groupe, pas une variation journalière du portefeuille. Les écarts d’arrondi sont calculés sur les montants non arrondis.

```sh
d=$(mktemp -d)
node --input-type=module > "$d/result.json" <<'JS'
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {ABC_PROTOCOL} from './models/dist/index.js';
import {paperDirectionalRegimes} from './models/dist/paper-breakout-regime.js';
const root=new URL('./packages/backtest/',import.meta.url).href;
const hook=registerHooks({resolve(s,c,next){return next(c.parentURL?.startsWith(root)&&s.startsWith('.')&&s.endsWith('.js')?s.slice(0,-3)+'.ts':s,c)}});
const {replayAbcEconomic}=await import('./packages/backtest/scripts/parity-replay.ts');hook.deregister();
const {input,rows}=await replayAbcEconomic('C',ABC_PROTOCOL.arms.C.configHash);
const hashes={};function read(name){const b=readFileSync(`docs/analysis/evidence-paper-${name}-2026-12-20.json`);hashes[name]=createHash('sha256').update(b).digest('hex');return JSON.parse(b)}
const b=read('asset-entry'),c=read('entry-cost'),d=read('exit-cost'),base=b.arms.C;
const h=createHash('sha256');for(const row of rows)h.update(JSON.stringify(row)+'\n');const trace=h.digest('hex');
assert.equal(trace,base.traceHashes.replay);assert.equal(rows.length,19196);assert.equal(input.datasetHash,b.reference.datasetHash);
for(const f of [c,d]){assert.equal(trace,f.trace);assert.equal(f.datasetHash,input.datasetHash)}
function snapshot(id,at){
 const i=(at-input.candles[id][0].start)/input.intervalMs-1;
 const {candleClosedAt,emaFast,emaSlow,trendStrength,plusDi,minusDi,atr}=input.snapshots[id][i];
 assert.equal(candleClosedAt,at-input.intervalMs);assert([emaFast,emaSlow,trendStrength,plusDi,minusDi,atr].every(Number.isFinite));
 const ind={emaFast,emaSlow,trendStrength,plusDi,minusDi,atr};
 const {isBullishRegime:up,isBearishRegime:down}=paperDirectionalRegimes(ind);assert(!(up&&down));
 return {...ind,regime:up?'UP':down?'DOWN':'NEUTRAL'};
}
const align=(r,side)=>r==='NEUTRAL'?'NEUTRAL':(r==='UP')===(side==='LONG')?'WITH':'AGAINST';
const counts={},orders=[];
for(const r of rows){
 const id=r.productId,at=r.closeAt,local=snapshot(id,at);counts[local.regime]=(counts[local.regime]??0)+1;
 if(r.positionQuantity!==0||r.dueAt===null)continue;
 assert.equal(r.admission,'APPROVED');assert.equal(r.order.type,'LIMIT');assert.equal(r.dueAt,at+input.intervalMs);
 const side=r.order.side==='BUY'?'LONG':'SHORT',price=r.order.limitPrice,btc=snapshot('BTC-USD',at).regime;
 const atrBp=10000*local.atr/price;
 const previous=snapshot(id,at-input.intervalMs).regime;
 orders.push({id,at,previous,order:r.order.clientOrderId,side,price,...local,alignment:align(local.regime,side),btc,btcAlignment:align(btc,side),atrBp,band:atrBp<9?'<1':atrBp<18?'1-2':atrBp<36?'2-4':'4+'});
}
assert.equal(orders.length,121);
const indices=[c.orders,base.trades,d.exits].map((list,i)=>{const m=new Map(list.map(x=>[i?x.key:x.order,x]));assert.equal(m.size,list.length);return m});
const [pending,trades,exits]=indices;
for(const o of orders){
 const e=pending.get(o.order);assert(pending.delete(o.order));
 assert.deepEqual([o.id,o.at,o.side,o.price,o.atrBp,o.band],[e.id,e.decision,e.side,e.p,e.atrBp,e.band]);
 o.outcome=e.outcome;if(e.outcome==='EXPIRED')continue;
 const key=JSON.stringify([o.id,o.side,o.at+input.intervalMs,o.price]);assert.equal(key,e.key);
 const t=trades.get(key),x=exits.get(key);assert(trades.delete(key)&&exits.delete(key));
 assert.equal(t.pnl,e.pnl);assert.equal(t.pnl,x.net);assert.equal(t.strategy,e.strategy);
 Object.assign(o,{key,strategy:t.strategy,exit:x.reason,net:t.pnl,stress:e.stress,fees:t.fees});
}
for(const m of indices)assert.equal(m.size,0);
const sum=(a,k)=>a.reduce((n,t)=>n+t[k],0);
function stats(a){const filled=a.filter(t=>t.outcome==='FILLED'),stops=filled.filter(t=>t.exit==='PAPER_STOP_LOSS');
 const dates=Object.groupBy(filled,t=>new Date(t.at).toISOString().slice(0,10));
 const daily=Object.values(dates).map(v=>sum(v,'net'));const net=sum(filled,'net');
 return {orders:a.length,filled:filled.length,wins:filled.filter(t=>t.net>0).length,stops:stops.length,stopNet:sum(stops,'net'),net,stress:sum(filled,'stress'),dates:daily.length,withoutBest:daily.length?net-Math.max(...daily):null,withoutWorst:daily.length?net-Math.min(...daily):null};}
const group=(fn,a=orders)=>Object.fromEntries(Object.entries(Object.groupBy(a,fn)).map(([k,v])=>[k,stats(v)]));
const total=stats(orders);assert.equal(total.filled,113);assert.equal(total.stops,35);assert(Math.abs(total.net-base.portfolio.pnl)<5e-8);
const period=t=>{const date=new Date(t.at).toISOString().slice(0,10);return date>='2026-12-08'&&date<='2026-12-12'?'8-12':'rest'};
const filled=orders.filter(t=>t.key);
const phase=t=>t.alignment!=='WITH'?'NEUTRAL':t.previous===t.regime?'PERSISTING':'NEW';
console.log(JSON.stringify({datasetHash:input.datasetHash,trace,hashes,counts,total,regime:group(t=>t.regime),alignment:group(t=>t.alignment),direction:group(t=>[t.side,t.regime]),amplitude:group(t=>[t.alignment,t.band]),strategy:group(t=>[t.strategy,t.alignment],filled),asset:group(t=>[t.id,t.side,t.alignment]),period:group(t=>[period(t),t.alignment]),phase:group(phase),phasePeriod:group(t=>[period(t),phase(t)]),phaseStrategy:group(t=>[t.strategy,phase(t)],filled),btc:group(t=>t.btcAlignment,orders.filter(t=>t.id!=='BTC-USD')),orders},null,2));
JS
cmp "$d/result.json" docs/analysis/evidence-paper-entry-regimes-2026-12-20.json
```
