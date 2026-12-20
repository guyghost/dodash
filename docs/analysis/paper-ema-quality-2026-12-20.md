# P2.0i — Qualité des croisements EMA de C

**Ne pas ajouter de seuil commun aux LONG et SHORT, ni sortir automatiquement au croisement inverse.** À actif comparable, un écart EMA plus large accompagne souvent les LONG gagnants, mais ne distingue pratiquement pas les SHORT gagnants. Un seul des cinq SHORT XRP perdants s’inverse rapidement.

[60 transactions, mesures et calculs](evidence-paper-ema-quality-2026-12-20.json) · [Régimes à l’entrée](paper-entry-regimes-2026-12-20.md) · [Stops et dénominateurs](paper-stop-diagnostic-2026-12-20.md)

## Périmètre

Archive historique du 28 novembre au 15 décembre 2026 UTC, portefeuille C de 40 000 USD fictifs. Seules les positions exécutées dont l’unique contributeur est `ema-cross` sont comptées, hors cinq confluences. Le [croisement EMA 9/21](../../packages/strategies/src/ema-cross.ts) est vérifié à la clôture de décision avec la clôture précédente. L’ordre passif est réglé cinq minutes plus tard. Chaque résultat inclut le glissement et les deux commissions. Les 60 positions couvrent 16 dates de décision, pas 60 essais indépendants.

| Sens | Gains / positions | Stop-loss | Net USD | Net à +4 pb par exécution | Sans meilleure date |
|---|---:|---:|---:|---:|---:|
| LONG | 17/27 | 8 | +29,13 | +17,86 | +8,26 |
| SHORT | 19/33 | 12 | +7,11 | −4,83 | −1,74 |
| Total | 36/60 | 20 | +36,24 | +13,03 | +13,42 |

Chaque ligne exclut sa propre meilleure date UTC de décision ; on y attribue le résultat entier de la position. Le stress de coût est séparé et retranche 4 pb du notionnel exécuté sur chaque jambe. Les 20 stops sont uniquement `PAPER_STOP_LOSS`. Du 8 au 12 décembre : 4 gains sur 15, 10 stops, −23,77 USD, contre 32 gains sur 45 et +60,01 ailleurs. Période repérée après coup, pas une règle calendaire.

| Actif | LONG : gains / positions, net USD | SHORT : gains / positions, net USD |
|---|---:|---:|
| BTC | 2/5 · −0,77 | 4/7 · −2,76 |
| ETH | 7/8 · +21,30 | 8/11 · +5,30 |
| SOL | 5/7 · +10,48 | 5/8 · +11,26 |
| XRP | 3/7 · −1,88 | 2/7 · −6,69 |

## Avant l’ordre : séparer les deux sens

Médianes gagnants / perdants. Les pentes sont les variations des EMA sur cinq minutes. Les variations de prix se terminent à la décision. Ces grandeurs, l’écart EMA 9 / EMA 21 et DI+ moins DI− sont multipliés par −1 pour les SHORT : positif signifie favorable au sens de l’entrée. L’ADX mesure la force, pas la direction.

| Indicateur | LONG gains / pertes | SHORT gains / pertes |
|---|---:|---:|
| Pente EMA 9, pb | 6,34 / 4,10 | 5,27 / 5,74 |
| Pente EMA 21, pb | 2,74 / 1,84 | 2,33 / 2,35 |
| Écart EMA, pb | 2,30 / 1,32 | 1,31 / 1,25 |
| Mouvement sur 5 min, pb | 21,46 / 12,66 | 8,77 / 19,94 |
| Mouvement sur 15 min, pb | 37,72 / 20,16 | 33,85 / 28,18 |
| Écart directionnel DI, points | 9,88 / 3,17 | 1,63 / 5,39 |
| ADX | 32,42 / 35,30 | 25,91 / 30,06 |

Dans chaque sens, comparer chaque gain à chaque perte du même actif. `within` est la fréquence à laquelle le gagnant présente une valeur supérieure, avec ½ pour les égalités. `score` autorise aussi les paires entre actifs. Les paires réutilisent les mêmes trades : ces fréquences ne sont pas des probabilités de succès.

- **Écart EMA** : 27/35 paires LONG (77,1 %) contre 30/61 SHORT (49,2 %). En retirant à tour de rôle chaque date de décision et en reformant les paires, 73,1–86,7 % contre 42,3–56,9 %. Pas de seuil sélectionné.
- **Mouvement sur 15 minutes** : 74,3 % en LONG et 62,3 % en SHORT. La seule direction du mouvement discrimine peu : 57 des 60 entrées vont déjà dans ce sens.
- **Signaux bruts et attribution** : quatre des 60 ordres avaient aussi un signal breakout brut de même sens, mais sans contribution finale de breakout. Un seul gain et −4,22 USD au total. Trois de ces quatre ont un ADX inférieur à 22 : la [politique](../../models/paper-signal-policy.ts) vérifie le nombre de signaux de même sens avant allocation, pas le nombre de contributeurs finalement retenus. Ne pas confondre ces quatre cas avec les cinq positions réellement attribuées aux deux stratégies.

## Les sept SHORT XRP

| Décision UTC | Régime local | Baisse sur 15 min, pb | ADX | Inversion rapide | Net USD |
|---|---|---:|---:|---|---:|
| 30 nov. 11:55 | Neutre | 24,27 | 32,82 | Non | −4,33 |
| 30 nov. 17:50 | Neutre | 27,76 | 25,98 | Non | −2,56 |
| 1 déc. 15:15 | Baissier | 66,57 | 49,09 | Non | −4,59 |
| 2 déc. 09:10 | Baissier | 33,85 | 29,91 | Non | +3,83 |
| 2 déc. 15:10 | Baissier | 77,21 | 26,92 | Non | −3,17 |
| 3 déc. 01:15 | Baissier | 19,03 | 40,40 | +5 min | −2,40 |
| 4 déc. 01:55 | Baissier | 36,10 | 25,83 | Non | +6,53 |

Les 26 autres SHORT EMA gagnent 13,80 USD, dont +4,88 pour les 15 sans régime confirmé. Les deux XRP neutres du 30 novembre perdent 6,88 USD ; les cinq baissiers ne gagnent ensemble que 0,20 USD. Les deux plus fortes baisses préalables sur 15 minutes sont suivies de pertes. Ni un régime confirmé ni une forte baisse ne suffisent. Sept cas sur cinq dates ne justifient pas une règle propre à XRP.

## Après l’entrée : croisement inverse

Première clôture où l’écart signé devient strictement négatif parmi le règlement (0), +5, +10 et +15 minutes. Il s’agit du chemin des EMA, pas nécessairement d’un ordre de sortie. Cette information est postérieure à la décision.

- 11 inversions, dont 2 gains et 9 pertes, net −13,68 USD. Parmi les 49 sans inversion, 34 gains et +49,93 USD ; cinq positions sont déjà fermées au plus tard au cycle +15 minutes.
- Deux inversions coïncident avec un stop : aucune anticipation possible. Les neuf autres précèdent la sortie et aucune limite n’est en attente. Sur ces neuf positions, une vente ou un rachat immédiat au [courtier simulé](../../packages/paper-execution/src/index.ts), au cours de clôture avec glissement et frais, améliore six résultats, mais donne **−16,51 au lieu de −9,51 USD**, soit −7,01 USD d’écart avant arrondi. Les deux gagnants ETH et XRP auraient été soldés en perte. Comparaison comptable à entrées et quantités constantes, sans réévaluer les réentrées ni le risque du portefeuille.

**Suite :** comparer les doubles signaux bruts aux véritables confluences EMA + breakout et aux signaux écartés par la politique. Aucun changement des stratégies, protections ou études réservées.

## Reproduction hors ligne

Depuis la racine, packages compilés, Node 22.23.3 et SWI-Prolog. Le script contrôle la trace de C et joint les entrées, les règlements et les issues par clé unique. `before` ne contient que les observations à la décision. `after.path` contient les quatre écarts signés suivants. Les dates absentes d’une fenêtre de retrait ne changent pas la comparaison.

```sh
d=$(mktemp -d)
node --input-type=module > "$d/result.json" <<'JS'
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {executePaperOrder} from './packages/paper-execution/dist/index.js';
import {createOrderIntent} from './packages/domain/dist/index.js';
import {ABC_PROTOCOL} from './models/dist/index.js';
const root=new URL('./packages/backtest/',import.meta.url).href;
const hook=registerHooks({resolve(s,c,next){return next(c.parentURL?.startsWith(root)&&s.startsWith('.')&&s.endsWith('.js')?s.slice(0,-3)+'.ts':s,c)}});
const {replayAbcEconomic}=await import('./packages/backtest/scripts/parity-replay.ts');hook.deregister();
const {input,rows}=await replayAbcEconomic('C',ABC_PROTOCOL.arms.C.configHash);
const hashes={};function read(name){const b=readFileSync(`docs/analysis/evidence-paper-${name}-2026-12-20.json`);hashes[name]=createHash('sha256').update(b).digest('hex');return JSON.parse(b)}
const g=read('entry-regimes'),b=read('asset-entry'),base=b.arms.C;
const h=createHash('sha256');for(const row of rows)h.update(JSON.stringify(row)+'\n');const trace=h.digest('hex');
assert.equal(trace,base.traceHashes.replay);assert.equal(trace,g.trace);assert.equal(rows.length,19196);assert.equal(input.datasetHash,g.datasetHash);assert.equal(hashes['asset-entry'],g.hashes['asset-entry']);
const ms=input.intervalMs;assert.equal(ms,300000);
const grid=new Map(rows.map(r=>[r.productId+':'+r.closeAt,r]));
assert.deepEqual([input.indicators.emaFastPeriod,input.indicators.emaSlowPeriod],[9,21]);
const selected=g.orders.filter(o=>o.strategy==='ema-cross');assert.equal(selected.length,60);
const trades=base.trades.filter(t=>t.strategy==='ema-cross');assert.deepEqual(selected.map(o=>o.key).sort(),trades.map(t=>t.key).sort());
const events=selected.map(o=>{
 const {id,at,price,side}=o,r=grid.get(id+':'+at),series=input.candles[id],i=(at-series[0].start)/ms-1;
 const sign=side==='LONG'?1:-1,action=sign===1?'BUY':'SELL';
 assert.equal(r.order.side,action);assert.equal(r.order.clientOrderId,o.order);assert.equal(r.order.limitPrice,price);assert.equal(r.dueAt,at+ms);
 assert(r.signals.some(s=>s.strategyId==='ema-cross'&&s.side===action&&s.reasonCode===(sign===1?'EMA_CROSS_UP':'EMA_CROSS_DOWN')));
 function snap(j){const s=input.snapshots[id][j];assert.equal(s.candleClosedAt,series[j].start);assert(!(s.signalEmaFast>0&&s.signalEmaSlow>0));return s;}
 const prev=snap(i-1),s=snap(i),close=series[i].close;
 assert.equal(series[i].start+ms,at);assert.equal(s.emaFast,o.emaFast);assert.equal(s.emaSlow,o.emaSlow);
 assert(sign*(prev.emaFast-prev.emaSlow)<=0&&sign*(s.emaFast-s.emaSlow)>0);
 const bp=(now,then)=>sign*10000*(now/then-1);
 const before={prevFast:prev.emaFast,prevSlow:prev.emaSlow,fast:s.emaFast,slow:s.emaSlow,fastSlope:bp(s.emaFast,prev.emaFast),slowSlope:bp(s.emaSlow,prev.emaSlow),gap:bp(s.emaFast,s.emaSlow),move5:bp(close,series[i-1].close),move15:bp(close,series[i-3].close),adx:s.trendStrength,di:sign*(s.plusDi-s.minusDi),atrBp:o.atrBp,alignment:o.alignment,raw:r.signals.filter(x=>x.side===action&&x.strategyId!=='ema-cross').map(x=>x.strategyId)};
 const t=trades.find(t=>t.key===o.key);assert.equal(t.entryAt,at+ms);assert.equal(t.entryPrice,price);assert.equal(t.pnl,o.net);
 const fills=grid.get(id+':'+t.entryAt).settlements.filter(x=>x.clientOrderId===o.order&&x.outcome==='FILLED');assert.equal(fills.length,1);assert.equal(fills[0].price,price);
 const path=[1,2,3,4].map(n=>{const x=snap(i+n);assert.equal(x.candleClosedAt+ms,at+n*ms);return bp(x.emaFast,x.emaSlow)});
 const j=path.findIndex(x=>x<0),firstMin=j<0?null:j*5;
 const after={path,firstMin,exitAt:t.exitAt,reason:o.exit,net:t.pnl,stress:o.stress,fee:t.fees};
 if(j>=0){const when=t.entryAt+j*ms,book=grid.get(id+':'+when);
 after.timing=when<Math.floor(t.exitAt/ms)*ms?'BEFORE':when===Math.floor(t.exitAt/ms)*ms?'SAME':'AFTER';
 if(after.timing==='BEFORE'&&book.dueAt===null){
 assert.equal(book.positionQuantity,t.positionQuantity);
 const intent=createOrderIntent({clientOrderId:o.key,decisionId:o.key,productId:id,strategyIds:['ema-cross'],side:sign===1?'SELL':'BUY',quantity:Math.abs(t.positionQuantity),type:'MARKET',limitPrice:null});assert(intent.ok);
 const mark=series[i+j+1].close,x=executePaperOrder(book,intent.value,mark,when+1,{...input.broker,allowShort:true});assert(x.ok);assert.equal(x.value.portfolio.positionQuantity,0);
 const px=mark*(1-sign*input.broker.slippageBps/10000);after.immediate=x.value.trade.realizedPnl;
 assert(Math.abs(after.immediate-((px-price)*t.positionQuantity-t.entryFee-px*Math.abs(t.positionQuantity)*input.broker.feeBps/10000))<5e-8);
 }}
 return {key:o.key,id,side,decision:at,date:new Date(at).toISOString().slice(0,10),before,after};
});
const sum=(a,k)=>a.reduce((n,x)=>n+x.after[k],0);
function stats(a){const daily=Object.values(Object.groupBy(a,x=>x.date)).map(v=>sum(v,'net'));const net=sum(a,'net');return {n:a.length,wins:a.filter(x=>x.after.net>0).length,stops:a.filter(x=>x.after.reason==='PAPER_STOP_LOSS').length,net,fees:sum(a,'fee'),stress:sum(a,'stress'),dates:daily.length,withoutBest:net-Math.max(...daily),withoutWorst:net-Math.min(...daily)};}
const group=f=>Object.fromEntries(Object.entries(Object.groupBy(events,f)).map(([k,v])=>[k,stats(v)]));
function median(a){a.sort((x,y)=>x-y);return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;}
function contrast(a,k){const wins=a.filter(x=>x.after.net>0),losses=a.filter(x=>x.after.net<0);assert.equal(wins.length+losses.length,a.length);assert(a.every(t=>Number.isFinite(t.before[k])));
 const pairs=wins.flatMap(w=>losses.map(l=>[w,l]));const score=ps=>ps.length?ps.reduce((n,[w,l])=>n+(1+Math.sign(w.before[k]-l.before[k]))/2,0)/ps.length:null;
 const same=pairs.filter(([w,l])=>w.id===l.id&&w.side===l.side);return {winMedian:median(wins.map(x=>x.before[k])),lossMedian:median(losses.map(x=>x.before[k])),score:score(pairs),within:score(same),samePairs:same.length};}
const metrics=['fastSlope','slowSlope','gap','move5','move15','adx','di','atrBp'];
const compare=a=>Object.fromEntries(metrics.map(k=>[k,contrast(a,k)]));
const period=x=>x.date>='2026-12-08'&&x.date<='2026-12-12'?'8-12':'rest';
const samples={all:events,...Object.groupBy(events,x=>x.side),...Object.groupBy(events,x=>[x.id,x.side]),...Object.groupBy(events,period)};
const total=stats(events);assert.equal(total.wins,36);assert.equal(total.stops,20);
const expected=Object.entries(base.groups).filter(([k])=>k.endsWith(':ema-cross')).reduce((s,[,v])=>s+v.pnl,0);assert(Math.abs(total.net-expected)<5e-8);
console.log(JSON.stringify({datasetHash:input.datasetHash,trace,hashes,total,asset:group(x=>[x.id,x.side]),direction:group(x=>x.side),regime:group(x=>[x.side,x.before.alignment]),period:group(period),raw:group(x=>x.before.raw.join('+')||'alone'),first:group(x=>x.after.firstMin??'none'),timing:group(x=>x.after.timing??'none'),contrast:Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,compare(v)])),events},null,2));
JS
cmp "$d/result.json" docs/analysis/evidence-paper-ema-quality-2026-12-20.json
node - "$d/result.json" <<'JS'
const {events}=require(process.argv[2]);
for(const side of ['LONG','SHORT']){
 const ts=events.filter(t=>t.side===side);
 const scores=[...new Set(ts.map(t=>t.date))].map(day=>{
  const a=ts.filter(t=>t.date!==day);
  const pairs=a.filter(t=>t.after.net>0).flatMap(w=>a.filter(l=>l.after.net<0&&l.id===w.id).map(l=>(1+Math.sign(w.before.gap-l.before.gap))/2));
  return pairs.reduce((n,x)=>n+x,0)/pairs.length;
 });
 console.log(side,Math.min(...scores),Math.max(...scores));
}
JS
```
