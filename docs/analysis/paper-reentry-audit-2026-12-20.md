# P2.0m — Réentrées du portefeuille C

**Dix décisions d’entrée exécutées suivent une sortie du même actif de moins d’une heure.** Les cinq après stop-loss fixe perdent 7,26 USD ; les cinq autres rapportent 11,88 USD. Il ne s’agit pas du rendement d’une règle de délai : un refus peut modifier la trajectoire.

## Délai observé

Pour chaque actif, regarder la dernière sortie exécutée avant la décision, toutes directions et stratégies confondues. Les 121 ordres d’entrée incluent huit expirations (une avant la première position de son actif), sans remise à zéro de l’horloge. Sur 113 ouvertures exécutées, les quatre premières rapportent 11,20 USD. Les 109 suivantes rapportent 108,65 USD. Délai médian de 7 h 05 avant décision, puis cinq minutes avant exécution. Une réentrée au sens large peut donc être un signal indépendant, même plusieurs jours plus tard.

| Délai sortie → décision, borne haute exclue | Exécutées | Gagnantes | Net USD | Avec +4 pb par jambe |
|---|---:|---:|---:|---:|
| 15–30 min | 1 | 0 | −3,56 | −4,08 |
| 30–60 min | 9 | 6 | +8,18 | +3,48 |
| 1–4 h | 26 | 19 | +43,71 | +30,17 |
| 4 h et plus | 73 | 44 | +60,31 | +27,62 |

| Résultat précédent | Sens suivant | Exécutées | Gagnantes | Net USD |
|---|---|---:|---:|---:|
| Gain | Même sens | 48 | 28 | +25,02 |
| Gain | Opposé | 21 | 19 | +58,36 |
| Perte | Même sens | 27 | 16 | +25,04 |
| Perte | Opposé | 13 | 6 | +0,22 |

En moins d’une heure, 6 reprises dans le même sens (+9,83 USD) et 4 inversions (−5,20) ; 3 après gain (+7,83) et 7 après perte (−3,21). Hors meilleure date de décision, les dix passent de +4,62 à −6,21 USD. Le stress comptable de 4 pb par exécution les ramène à −0,61 USD.

## Motif et volatilité

Les 35 entrées suivant un stop fixe rapportent 22,64 USD : cinq rapides (2 gains, 3 pertes) puis 30 au-delà d’une heure (+29,90). Les cinq rapides concernent BTC et SOL seulement. Une inversion SOL coûte 6,25 USD le 8 décembre ; les quatre autres perdent ensemble 1,01 USD. Quatre décisions du 8 au 12 décembre perdent 8,70 USD, la cinquième gagne 1,44 USD le 15. Aucune extrapolation à ETH ou XRP.

Sur ces cinq cas, les [classes ATR/coût](paper-entry-cost-2026-12-20.md) à la nouvelle décision comptent une volatilité faible (+3,59 USD), deux moyennes (−4,81) et deux fortes (−6,04). Ces deux dernières proviennent de BTC, un effet de volatilité ne peut pas être isolé. Pas de règle ATR supplémentaire. Les exemples du 5 décembre dans les variantes de sortie ne sont pas des réentrées de C.

## Le délai de C est-il effectif ?

Le [filtre](../../models/paper-signal-policy.ts) impose le maximum entre 5 min de risque et trois bougies de 5 min, comparaison stricte. Après une sortie LIMIT à la clôture, la décision est possible à +15 min. Après une sortie MARKET horodatée à clôture +1 ms, la troisième clôture arrive 1 ms trop tôt : première décision possible à 19 min 59,999 s. Le minimum observé est précisément ce délai (24 min 59,999 s avant exécution). Aucun contournement constaté.

Sur 17 967 appels du filtre à plat, 339 dans la fenêtre interdite (113 sorties), 74 avec signal actif. En réévaluant le seul filtre sans date précédente, trois seulement conservent un signal actif : deux à l’instant d’une clôture passive, déjà dans le délai de risque de cinq minutes, et un breakout LONG ETH le 7 décembre à 05:10 UTC, 1 ms avant la borne des 15 minutes. Cela ne fait pas trois transactions manquées : ni l’allocation, ni le risque, ni l’exécution ne sont simulés dans cette vérification. Les décisions originales restent inchangées.

## Reproduction des [événements et appels bloqués](evidence-paper-reentry-audit-2026-12-20.json)

Racine, dépendances construites, Node 22.23.3 et SWI-Prolog. `decisionMs` et `fillMs` partent de la même sortie. `otherwise` indique uniquement les signaux passant les autres critères de la politique. Les sommes sont arrondies séparément.

```sh
set -e
out=$(mktemp)
node --input-type=module <<'JS' > "$out"
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
const root=new URL('./packages/backtest/',import.meta.url).href;
const calls=new Map(),blocked=[];
const active=ss=>ss.filter(s=>s.side!=='HOLD').map(s=>s.strategyId+':'+s.side);
globalThis.observe=(i,d,filter)=>{
 const {productId:id,triggeredAt:at,lastTradeAt:last}=i;
 assert.equal(i.timeframeMs,300000);assert.equal(i.riskCooldownMs,300000);assert.equal(i.policy?.postCloseCooldownBarsMultiMinute??3,3);
 const key=id+':'+at;assert(!calls.has(key));calls.set(key,last);
 if(last===null||at-last>=900000)return;
 assert.equal(d.length,0);const raw=active(i.signals);
 const otherwise=raw.length?active(filter({...i,lastTradeAt:null}).map(x=>x.signal)):[];
 blocked.push({id,at,last,raw,otherwise});
};
const hook=registerHooks({resolve(s,c,next){
 if(c.parentURL===root+'src/replay.ts'&&s==='@dodash/models'){
 const url=JSON.stringify(next(s,c).url);
 const code=`export * from ${url};import {filterPaperEntrySignals as filter} from ${url};export function filterPaperEntrySignals(i){const d=filter(i);globalThis.observe(i,d,filter);return d}`;
 return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(code)};
 }
 return next(c.parentURL?.startsWith(root)&&s.startsWith('.')&&s.endsWith('.js')?s.slice(0,-3)+'.ts':s,c);
}});
const {ABC_PROTOCOL}=await import('./models/dist/index.js');
const {replayAbcEconomic}=await import('./packages/backtest/scripts/parity-replay.ts');hook.deregister();
const {input,rows}=await replayAbcEconomic('C',ABC_PROTOCOL.arms.C.configHash);delete globalThis.observe;
const read=name=>JSON.parse(readFileSync(`docs/analysis/evidence-paper-${name}-2026-12-20.json`));
const base=read('asset-entry'),c=base.arms.C,h=createHash('sha256');for(const r of rows)h.update(JSON.stringify(r)+'\n');const trace=h.digest('hex');
assert.equal(trace,c.traceHashes.replay);assert.equal(input.datasetHash,base.reference.datasetHash);assert.equal(rows.length,19196);
const grid=new Map(rows.map(r=>[r.productId+':'+r.closeAt,r]));
const {orders}=read('entry-regimes'),{exits}=read('exit-cost');const prior=new Map(),events=[];
for(const o of orders.slice().sort((a,b)=>a.at-b.at)){
 const {id,at,side,band,atrBp,outcome}=o,k=id+':'+at,r=grid.get(k),p=prior.get(id);
 assert.equal(calls.get(k),p?.exitAt??null);assert.equal(r.order.clientOrderId,o.order);assert.equal(r.dueAt,at+input.intervalMs);
 const f=grid.get(id+':'+r.dueAt).settlements.find(s=>s.clientOrderId===o.order);assert.equal(f.outcome,outcome);
 const m={id,at,side,band,atrBp,outcome};events.push(m);
 if(p){const delay=at-p.exitAt;assert(delay>=900000);Object.assign(m,{previous:p.key,exit:p.exitAt,reason:exits.find(t=>t.key===p.key).reason,previousNet:p.pnl,direction:side===p.side?'SAME':'OPPOSITE',decisionMs:delay,window:delay<1800000?'15-30':delay<3600000?'30-60':delay<14400000?'60-240':'240+'});}
 if(outcome==='EXPIRED')continue;
 const t=c.trades.find(t=>t.key===o.key);assert.equal(t.entryAt,f.executedAt);assert.equal(t.entryPrice,f.price);assert.equal(t.pnl,o.net);assert.equal(t.side,side);assert.equal(t.productId,id);
 const end=grid.get(id+':'+(t.exitAt-t.exitAt%input.intervalMs));assert(end.settlements.some(f=>f.outcome==='FILLED'&&f.executedAt===t.exitAt&&f.price===t.exitPrice));
 Object.assign(m,{key:t.key,entry:t.entryAt,net:t.pnl,stress:o.stress,strategy:t.strategy,fillMs:p?t.entryAt-p.exitAt:null});prior.set(id,t);
}
for(const b of blocked){assert(c.trades.some(t=>t.productId===b.id&&t.exitAt===b.last));assert.equal(grid.get(b.id+':'+b.at).order,null)}
assert.equal(events.length,121);assert.equal(new Set(events.filter(m=>m.key).map(m=>m.key)).size,113);assert.equal(events.filter(m=>m.key&&m.previous).length,109);
console.log(JSON.stringify({trace,rows:rows.length,calls:calls.size,blocked,events},null,2));
JS
cmp "$out" docs/analysis/evidence-paper-reentry-audit-2026-12-20.json
```
