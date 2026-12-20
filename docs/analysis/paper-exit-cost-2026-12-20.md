# P2.0d — Pourquoi 79 sorties au marché ?

**Aucune des 79 sorties MARKET n’est une sortie ordinaire que l’on pourrait rendre passive.** Les 79 sont des protections. Les autres motifs donnent déjà lieu à une tentative LIMIT. Ne pas retarder les stops. La question utile est plutôt de savoir si l’attente passive sur les prises de bénéfice vaut son coût.

[Diagnostic des entrées](paper-entry-cost-2026-12-20.md) · [Détail des sorties, tentatives et comparaisons](evidence-paper-exit-cost-2026-12-20.json) · [Transactions de C](evidence-paper-asset-entry-2026-12-20.json)

## Motif effectif de la fermeture

Portefeuille C, 28 novembre – 15 décembre 2026 UTC, 40 000 USD fictifs, 113 positions clôturées. Montants en USD ; commissions et glissement de **sortie** seulement dans les colonnes de coût. Le net du trade intègre déjà les deux jambes, ne rien soustraire à nouveau.

| Motif final | Type | Nombre | Gagnants | Commission | Glissement simulé | Net des trades |
|---|---|---:|---:|---:|---:|---:|
| Stop-loss | MARKET | 35 | 0 | 11,99 | 4,00 | −132,69 |
| Stop suiveur | MARKET | 29 | 29 | 9,98 | 3,33 | +64,18 |
| Stop prioritaire pendant l’attente | MARKET | 15 | 13 | 5,02 | 1,67 | +43,27 |
| Signal ordinaire | LIMIT | 23 | 23 | 1,60 | 0 | +91,24 |
| Prise de bénéfice | LIMIT | 7 | 7 | 0,36 | 0 | +59,09 |
| Retournement du marché directeur | LIMIT | 4 | 0 | 0,23 | 0 | −5,25 |
| **Total** | | **113** | **72** | **29,17** | **9,00** | **+119,85** |

Le [modèle de sortie](../../models/paper-signal-policy.ts) force le marché pour les stops fixes et suiveurs. Le [stop prioritaire](../../models/paper-replay-prior-stop.ts) annule une limite en attente et ferme la position avant une nouvelle évaluation. Ces 15 cas sont classés séparément, sans deviner un sous-type. Coût des 79 sorties MARKET : 35,98 USD, contre 2,19 USD pour les 34 LIMIT. Le glissement est mesuré par rapport au prix de référence du simulateur, pas au seuil du stop. Le zéro des limites ne mesure pas le coût d’attente. Les catégories répondent à des situations différentes : leurs nets ne mesurent pas l’effet causal du type d’ordre.

Sur les 23 LONG BTC : 12 stop-loss (−44,50 USD), 5 stops suiveurs (+17,26), 3 stops prioritaires (+11,45) et 3 signaux passifs (+12,89). Les 20 sorties au marché sont donc bien des protections.

## Comparaison à position constante

52 tentatives passives sur 50 positions : 34 remplies, 15 annulées par stop, 3 expirées. Deux positions ont reçu une seconde tentative après expiration. Pour ne compter chaque position qu’une fois, comparer la sortie finale observée à un MARKET théorique dès la **première** tentative, sur la même quantité, à la clôture de décision avec 2 pb de glissement défavorable et 6 pb de commission. Aucun prix futur ne détermine cette alternative. Les 63 autres positions n’avaient pas de tentative passive.

| Première tentative | Positions | Net observé | Net immédiat | Observé − immédiat |
|---|---:|---:|---:|---:|
| Remplie | 32 | 143,16 | 128,29 | +14,87 |
| Annulée par stop | 15 | 43,27 | 63,72 | −20,45 |
| Expirée | 3 | 4,23 | 4,66 | −0,43 |
| **Total** | **50** | **190,66** | **196,67** | **−6,01** |

Ces issues sont connues **après** la décision. Impossible de sélectionner les seules annulations à l’avance. Par motif connu au départ : signal ordinaire (30) −1,49 USD, prise de bénéfice (14) −3,82, retournement (6) −0,70. L’attente gagne 36 fois sur 50, mais ses désavantages sont plus grands. Hors décisions du 3 décembre, l’écart reste de −1,60 USD. Les valeurs sont arrondies après calcul.

**Limite :** les 6,01 USD ne sont pas un gain de portefeuille démontré. Une sortie anticipée change les opportunités, le délai avant réentrée, le risque et les tailles ultérieures. La comparaison ne modifie pas ces trajectoires. Prochaine hypothèse à tester séparément : sortie immédiate sur `PAPER_TAKE_PROFIT` seulement, à la clôture réellement disponible (jamais au meilleur prix de la mèche), en gardant tous les stops prioritaires. Pas d’activation ni de modification des études réservées.

## Reproduction

Depuis la racine, dépendances compilées, Node 22.23.3 et SWI-Prolog local. L’observateur en mémoire lit la décision sans la modifier, uniquement pour le miroir. Il vérifie l’empreinte des 19 196 lignes, les règlements et les frais contre C. Les signaux bruts ne suffisent pas à identifier le motif. Les 50 calculs immédiats ont également été vérifiés séparément avec [executePaperOrder](../../packages/paper-execution/src/index.ts).

```sh
d=$(mktemp -d)
node --input-type=module > "$d/result.json" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
import {ABC_PROTOCOL} from './models/dist/index.js';
const root=new URL('./packages/backtest/',import.meta.url).href;
const observed=new Map();
// Only the mirror imports this transparent observer; keep the original decisions.
globalThis.observeExit=(i,d)=>{
 const k=i.productId+':'+(i.lastCandle.start+i.timeframeMs);
 assert(!observed.has(k));observed.set(k,{reason:d.kind==='EXIT'?d.reasonCode:'SIGNAL',forced:d.forceMarketExecution??false});
};
const hook=registerHooks({resolve(s,c,next){
 if(c.parentURL===root+'src/replay.ts'&&s==='@dodash/models'){
 const url=JSON.stringify(next(s,c).url);
 const code=`export * from ${url};import {evaluatePaperOpenPositionExit as decide} from ${url};
 export function evaluatePaperOpenPositionExit(i){const d=decide(i);globalThis.observeExit(i,d);return d}`;
 return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(code)};
 }
 return next(c.parentURL?.startsWith(root)&&s.startsWith('.')&&s.endsWith('.js')?s.slice(0,-3)+'.ts':s,c);
}});
const {replayAbcEconomic}=await import('./packages/backtest/scripts/parity-replay.ts');hook.deregister();
const {input,rows}=await replayAbcEconomic('C',ABC_PROTOCOL.arms.C.configHash);
delete globalThis.observeExit;
const frozen=JSON.parse(readFileSync('docs/analysis/evidence-paper-asset-entry-2026-12-20.json'));
const c=frozen.arms.C,h=createHash('sha256');for(const r of rows)h.update(JSON.stringify(r)+'\n');
assert.equal(h.digest('hex'),c.traceHashes.replay);assert.equal(input.datasetHash,frozen.reference.datasetHash);
const grid=new Map(rows.map(r=>[r.productId+':'+r.closeAt,r]));
const attempts=[],exits=[];
for(const r of rows){
 const id=r.productId,at=r.closeAt,k=id+':'+at,prior=grid.get(id+':'+(at-input.intervalMs));
 const cancel=r.settlements.find(s=>s.reason==='PRIOR_STOP');
 if(cancel){assert.equal(cancel.outcome,'CANCELLED');assert.equal(r.order.type,'MARKET');assert.equal(prior.order.clientOrderId,cancel.clientOrderId);assert.equal(prior.dueAt,at);assert(!observed.has(k));}
 if(r.dueAt!==null&&r.positionQuantity!==0){
 const d=observed.get(k);assert.equal(d.forced,false);assert.equal(r.order.type,'LIMIT');
 const [s]=grid.get(id+':'+r.dueAt).settlements.filter(s=>s.parentClose===at&&s.clientOrderId===r.order.clientOrderId);assert(s);
 attempts.push({id,at,reason:d.reason,outcome:s.outcome});
 }
 if(!prior?.positionQuantity||r.positionQuantity!==0)continue;
 const fills=r.settlements.filter(s=>s.outcome==='FILLED');assert.equal(fills.length,1);const [f]=fills;
 const parent=id+':'+f.parentClose,order=grid.get(parent).order;assert.equal(order.clientOrderId,f.clientOrderId);
 const market=order.type==='MARKET',decision=observed.get(parent);
 const reason=cancel?'PRIOR_STOP':decision.reason;
 if(market){assert.equal(f.parentClose,at);assert(cancel||decision.forced);assert(['PAPER_STOP_LOSS','PAPER_TRAILING_STOP','PRIOR_STOP'].includes(reason));}
 else {assert(!cancel&&!decision.forced);assert.equal(order.type,'LIMIT');assert.equal(f.parentClose,at-input.intervalMs);}
 const trades=c.trades.filter(t=>t.productId===id&&t.exitAt===f.executedAt);assert.equal(trades.length,1);const [t]=trades;
 assert.equal(t.exitFee,f.fee);assert.equal(t.exitPrice,f.price);assert.equal(t.positionQuantity,prior.positionQuantity);
 const slip=(f.referencePrice-f.price)*t.positionQuantity;
 assert(Math.abs(slip-(market?input.broker.slippageBps*f.referencePrice*f.quantity/10000:0))<1e-8);
 assert(Math.abs(f.fee-f.price*f.quantity*(market?input.broker.feeBps:input.broker.makerFeeBps)/10000)<1e-8);
 exits.push({key:t.key,id,side:t.side,at:f.executedAt,type:order.type,reason,priorReason:cancel?observed.get(id+':'+cancel.parentClose).reason:null,entryFee:t.entryFee,exitFee:f.fee,slip,cost:slip+f.fee,net:t.pnl});
}
assert.equal(new Set(exits.map(x=>x.key)).size,c.portfolio.closed);
const sum=(ts,k)=>ts.reduce((n,t)=>n+t[k],0);
assert(Math.abs(sum(exits,'net')-c.portfolio.pnl)<5e-8);assert(Math.abs(sum(exits,'entryFee')+sum(exits,'exitFee')-c.portfolio.fees)<5e-8);
const group=fn=>Object.fromEntries(Object.entries(Object.groupBy(exits,fn)).map(([k,ts])=>[k,{n:ts.length,wins:ts.filter(t=>t.net>0).length,...Object.fromEntries(['entryFee','exitFee','slip','cost','net'].map(k=>[k,sum(ts,k)]))}]));
const pairs=[];let matched=0;
for(const t of c.trades){
 const list=attempts.filter(a=>a.id===t.productId&&a.at>=t.entryAt&&a.at<t.exitAt);
 if(!list.length)continue;
 matched+=list.length;
 const [first]=list,r=grid.get(first.id+':'+first.at),q=t.positionQuantity;
 assert.equal(r.positionQuantity,q);assert.equal(r.order.quantity,Math.abs(q));
 const candle=input.candles[first.id].find(x=>x.start+input.intervalMs===first.at);
 const price=candle.close*(1-Math.sign(q)*input.broker.slippageBps/10000);
 const fee=price*Math.abs(q)*input.broker.feeBps/10000;
 const immediate=(price-t.entryPrice)*q-t.entryFee-fee;
 const delta=t.pnl-immediate;
 assert(Math.abs(delta-((t.exitPrice-price)*q+fee-t.exitFee))<1e-8);
 pairs.push({key:t.key,first:first.at,reason:first.reason,outcome:first.outcome,close:candle.close,immediate,actual:t.pnl,delta});
}
assert.equal(matched,attempts.length);
console.log(JSON.stringify({pairs,datasetHash:input.datasetHash,trace:c.traceHashes.replay,byReason:group(t=>t.reason),byType:group(t=>t.type),attempts,exits},null,2));
JS
cmp "$d/result.json" docs/analysis/evidence-paper-exit-cost-2026-12-20.json
```
