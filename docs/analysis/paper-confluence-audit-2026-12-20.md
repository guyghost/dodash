# P2.0j — Du signal brut à l’exécution dans C

Sur 19 196 observations, les 108 croisements EMA accompagnés d’une cassure sont tous de même sens (66 achats, 42 ventes). Cinq surviennent en position : trois réductions et deux sans ordre. Le miroir a effectivement appelé le filtre d’entrée pour les 103 autres, sans déduire l’état initial de la position finale.

- 93 paires entièrement rejetées. Motifs communs **non exclusifs** : filtre de tendance 77, mouvement excessif (`CLIMAX`) 40, extension de la plage (`STRETCH`) 17, délai après clôture 2, direction BTC 1. Les éventuels motifs propres à la cassure ne suffisent pas à expliquer le rejet des deux.
- Six ordres LIMIT à deux contributeurs, dont un SHORT BTC expiré. L’allocation MAX ne cumule pas les tailles.
- Quatre ordres EMA seuls : ADX inférieur à 18 pour SOL LONG, BTC LONG et ETH SHORT ; mauvaise position de clôture pour BTC SHORT (ADX 39,86). Les trois premiers échappent au seuil EMA de 22 car la politique compte les signaux bruts de même sens. Ensemble ils perdent seulement 0,49 USD ; le quatrième perd 3,73 USD.

| Signaux EMA et breakout bruts | Contributeurs après filtrage | Exécutions | Gains (nombre) | Net USD |
|---|---|---:|---:|---:|
| Les deux | Les deux | 5 | 5 | +27,18 |
| Les deux | EMA | 4 | 1 | −4,22 |
| EMA | EMA | 56 | 35 | +40,47 |
| Breakout | Breakout | 48 | 31 | +56,43 |

Les cinq gains viennent de SOL (12,35 USD), XRP (10,26) et BTC (4,57), aucun d’ETH. Les quatre cas RSI opposés au couple brut ne constituent pas une troisième confirmation. Les résultats des groupes ne sont pas les résultats d’une nouvelle stratégie : retirer un ordre peut rendre une autre entrée possible.

## Reproduction de l’[audit individuel](evidence-paper-confluence-audit-2026-12-20.json)

Depuis la racine, dépendances construites, Node 22.23.3 et SWI-Prolog. Observation en mémoire des conditions et du résultat ordinaire. Les marqueurs compilés doivent être uniques ; `common` recense les motifs partagés, `breakout` le premier motif spécifique vérifié hors délai, `keep` les contributeurs actifs. L’empreinte doit rester celle de C.

```sh
out=$(mktemp)
node --input-type=module <<'JS' > "$out"
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
const root=new URL('./packages/backtest/',import.meta.url).href;
const policy=new URL('./models/dist/paper-signal-policy.js',import.meta.url).href;
const flags=new Map(),filtered=new Map();
function pair(ss){return ['breakout','ema-cross'].every(id=>ss.some(s=>s.strategyId===id&&s.side!=='HOLD'))}
const key=i=>i.productId+':'+i.triggeredAt;
globalThis.inspectFlags=(i,data)=>{if(pair(i.signals))flags.set(key(i),data)};
globalThis.inspectKept=(i,entries)=>{if(pair(i.signals))filtered.set(key(i),entries.map(t=>t.signal).filter(s=>s.side!=='HOLD').map(s=>s.strategyId))};
const hook=registerHooks({resolve(s,c,next){
 if(c.parentURL===root+'src/replay.ts'&&s==='@dodash/models'){
 const url=JSON.stringify(next(s,c).url);
 const code=`export * from ${url};import {filterPaperEntrySignals as filter} from ${url};export function filterPaperEntrySignals(i){const d=filter(i);globalThis.inspectKept(i,d);return d}`;
 return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(code)};
 }
 return next(c.parentURL?.startsWith(root)&&s.startsWith('.')&&s.endsWith('.js')?s.slice(0,-3)+'.ts':s,c);
},load(url,context,next){const r=next(url,context);if(url!==policy)return r;
 let src=String(r.source);
 function mark(needle,expr){assert.equal(src.split(needle).length,2);src=src.replace(needle,`globalThis.inspectFlags(input,${expr});\n    `+needle)}
 mark('if (input.lastTradeAt !== null &&\n        input.triggeredAt - input.lastTradeAt < postCloseCooldownMs)',`{cooldown:true}`);
 mark('const adjusted = [];',`{cooldown:false,blockedByBoxStretch,btcBearBlock,btcBullBlock,blockByTrendForBuy,blockByTrendForSell,isBearishRegime,isBullishRegime,climaxRsiHigh,climaxRsiLow,climaxAtrBull,climaxAtrBear,closePos,highest20,lowest20}`);
 return {...r,source:src};}});
const {ABC_PROTOCOL}=await import('./models/dist/index.js');
const {replayAbcEconomic}=await import('./packages/backtest/scripts/parity-replay.ts');hook.deregister();
const {input,rows}=await replayAbcEconomic('C',ABC_PROTOCOL.arms.C.configHash);
delete globalThis.inspectFlags;delete globalThis.inspectKept;
const base=JSON.parse(readFileSync('docs/analysis/evidence-paper-asset-entry-2026-12-20.json'));
const c=base.arms.C,h=createHash('sha256');for(const row of rows)h.update(JSON.stringify(row)+'\n');const trace=h.digest('hex');
assert.equal(trace,c.traceHashes.replay);assert.equal(input.datasetHash,base.reference.datasetHash);assert.equal(rows.length,19196);
const matches=[],seen=new Set();
for(const r of rows.filter(r=>pair(r.signals))){
 const id=r.productId,at=r.closeAt,k=id+':'+at;
 const side=r.signals.find(s=>s.strategyId==='ema-cross').side;assert.equal(r.signals.find(s=>s.strategyId==='breakout').side,side);
 const m={id,at,side,rsi:r.signals.find(s=>s.strategyId==='rsi-reversion').side,admission:r.admission};matches.push(m);
 if(!filtered.has(k)){const prev=rows.find(t=>t.productId===id&&t.closeAt===at-input.intervalMs);assert(prev.positionQuantity!==0);m.stage=r.order?'REDUCTION':'OPEN';continue;}
 const f=flags.get(k),keep=filtered.get(k),buy=side==='BUY';assert(f);
 const i=(at-input.candles[id][0].start)/input.intervalMs-1,s=input.snapshots[id][i],close=input.candles[id][i].close;
 const common=[];let breakout=null;
 if(f.cooldown)common.push('COOLDOWN');else{
 if(s.trendStrength<18)breakout='ADX';else if(buy?f.closePos<0.65:f.closePos>0.35)breakout='CLOSE_POSITION';else if(buy?close<f.highest20+s.atr*0.12:close>f.lowest20-s.atr*0.12)breakout='DISTANCE';
 if(f.blockedByBoxStretch)common.push('STRETCH');
 if(buy?f.btcBearBlock:f.btcBullBlock)common.push('BTC');
 if(buy?f.blockByTrendForBuy:f.blockByTrendForSell)common.push('TREND');
 if(buy?f.isBearishRegime:f.isBullishRegime)common.push('REGIME');
 if(buy?s.rsi>f.climaxRsiHigh||close>s.emaSlow+s.atr*f.climaxAtrBull:s.rsi<f.climaxRsiLow||close<s.emaSlow-s.atr*f.climaxAtrBear)common.push('CLIMAX');
 }
 assert.equal(keep.includes('ema-cross'),!common.length);assert.equal(keep.includes('breakout'),!common.length&&!breakout);
 Object.assign(m,{adx:s.trendStrength,common,breakout,keep});
 if(!r.order){assert.equal(keep.length,0);m.stage='FILTERED';continue;}
 assert.equal(r.dueAt,at+input.intervalMs);assert.equal(r.order.side,side);assert.equal(r.order.type,'LIMIT');
 const settled=rows.find(t=>t.productId===id&&t.closeAt===r.dueAt).settlements.filter(x=>x.clientOrderId===r.order.clientOrderId);assert.equal(settled.length,1);
 const [x]=settled;m.stage=x.outcome;if(x.outcome!=='FILLED')continue;
 const trade=c.trades.find(t=>t.productId===id&&t.entryAt===x.executedAt&&t.entryPrice===x.price);assert(trade&&!seen.has(trade.key));seen.add(trade.key);
 assert.equal(trade.strategy,keep.slice().sort().join('+'));Object.assign(m,{key:trade.key,net:trade.pnl});
}
assert.equal(filtered.size,matches.filter(m=>m.keep).length);assert.equal(flags.size,filtered.size);
function totals(ts){return {count:ts.length,wins:ts.filter(t=>t.pnl>0).length,net:ts.reduce((n,t)=>n+t.pnl,0)}}
const groups=Object.fromEntries(Object.entries(Object.groupBy(c.trades,t=>`${seen.has(t.key)?'DOUBLE':'SINGLE'}:${t.strategy}`)).map(([k,v])=>[k,totals(v)]));
console.log(JSON.stringify({datasetHash:input.datasetHash,trace,rows:rows.length,groups,matches},null,2));
JS
cmp "$out" docs/analysis/evidence-paper-confluence-audit-2026-12-20.json
```
