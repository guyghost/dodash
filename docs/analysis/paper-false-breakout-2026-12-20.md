# P2.0h — Les cassures qui repassent sous la résistance

**Ne pas imposer une sortie au premier retour sous la résistance.** Sur 48 LONG breakout seuls, les 22 retours observés dans les 15 minutes suivant l’exécution comprennent 14 pertes mais aussi huit gains. Au moment où le retour devient visible, vendre au marché aurait donné −47,36 USD au lieu de −18,43 sur ces mêmes positions. Ce calcul ne rejoue pas les entrées suivantes.

[Mesures individuelles et simulations](evidence-paper-false-breakout-2026-12-20.json) · [Régimes à l’entrée](paper-entry-regimes-2026-12-20.md) · [Stops](paper-stop-diagnostic-2026-12-20.md)

## Échantillon

Portefeuille historique C du 28 novembre au 15 décembre 2026, 16 dates UTC de décision représentées. Sélection par contributeur de l’ordre rempli, pas par signal brut : 48 entrées `breakout` seules, toutes LONG. Les cinq confluences avec EMA sont exclues, ainsi que les entrées non exécutées. Les nets en USD incluent les frais et le glissement. Un stop désigne uniquement `PAPER_STOP_LOSS`.

| Actif | Positions | Gains | Stops | Net USD | Retour sous le niveau à 0–15 min |
|---|---:|---:|---:|---:|---:|
| BTC | 18 | 9 | 9 | −2,13 | 12 |
| ETH | 15 | 10 | 3 | +17,74 | 6 |
| SOL | 10 | 8 | 2 | +18,06 | 3 |
| XRP | 5 | 4 | 1 | +22,76 | 1 |
| **Total** | **48** | **31** | **15** | **+56,43** | **22** |

## Informations disponibles à la décision

Résistance R = plus haut des 20 bougies de cinq minutes **précédant** la bougie de décision. La [stratégie](../../packages/strategies/src/breakout.ts) et la [politique](../../models/paper-signal-policy.ts) sélectionnent déjà les cassures : volume relatif ≥ 0,9, force de tendance ≥ 18, dépassement ≥ 0,12 ATR et clôture dans les 35 % supérieurs de la bougie. Pour les 48 observations, la limite et le prix d’entrée correspondent à la clôture de décision. Le remplissage est seulement connu cinq minutes plus tard.

| Mesure | Médiane des 31 gains | Médiane des 17 pertes | Comparaisons gagnantes, même actif |
|---|---:|---:|---:|
| Dépassement de R, pb de R | 18,40 | 8,87 | 64,9 % |
| Dépassement de R, en ATR | 0,513 | 0,461 | 60,9 % |
| Volume / moyenne des 20 volumes précédents | 2,29 | 2,43 | 46,4 % |
| Amplitude haut−bas, en ATR | 1,67 | 1,61 | 57,0 % |
| Position de clôture dans la bougie | 81,5 % | 78,4 % | 56,0 % |
| ATR en pb du prix limite | 31,95 | 24,63 | 64,9 % |

Dernière colonne : parmi les 151 paires gain/perte d’un même actif, part où la mesure du gagnant est supérieure (égalité = ½). Les paires réutilisent les mêmes trades ; ce n’est ni un taux de réussite futur ni une validation indépendante. `score` dans le JSON inclut aussi les paires entre actifs, `within` reste sur le même actif.

- **Distance :** le dépassement en points de base distingue surtout les résultats ETH (92 % des 50 paires), pas BTC (50,6 % des 81 paires). Une fois rapporté à l’ATR, le contraste diminue globalement. Rien ne justifie de choisir un nouveau seuil à partir de ces médianes.
- **Volume :** au seuil existant de pic de volume (2×), 17/27 gains et +25,44 USD, contre 14/21 et +30,99 en dessous. Ces chiffres ne disent rien sur les entrées déjà bloquées sous 0,9×.

## Après l’ordre : le retour n’est pas connu à l’entrée

Niveau R inchangé. Premier **cours de clôture strictement inférieur** à R, parmi la clôture de règlement (0) et les trois suivantes (+5, +10 et +15 minutes). Pas de mèche ni de reconstruction de l’ordre des événements intrabougie. La fenêtre couvre les quatre clôtures même si la position a déjà été fermée ; les 22 premiers retours surviennent tous avant la clôture de sortie, sans ordre en attente. Parmi les 26 autres, 15 positions sont déjà closes au plus tard sur le cycle +15 min : « aucun retour » décrit le prix, pas une durée de détention minimale.

| Premier retour | Positions | Gains | Stops | Net observé | Net si vente immédiate |
|---|---:|---:|---:|---:|---:|
| Au règlement | 12 | 5 | 7 | −15,00 | −26,64 |
| +5 min | 8 | 2 | 4 | −13,51 | −15,23 |
| +10 ou +15 min | 2 | 1 | 1 | +10,08 | −5,48 |
| Aucun à 15 min | 26 | 23 | 3 | +74,86 | — |

Simulation comptable complémentaire après observation des retours : conserver l’entrée et la quantité, vendre au premier cours de clôture sous R avec [le courtier simulé](../../packages/paper-execution/src/index.ts), 2 pb de glissement défavorable et 6 pb de commission à la sortie. Les coûts d’entrée sont inclus une seule fois. Aucune annulation rétroactive d’un ordre déjà rempli. Cette comparaison n’autorise ni réentrée ni changement de taille ultérieur.

- Les 14 perdantes récupèrent ensemble 24,70 USD, dont 11 positions améliorées. Les huit gagnantes passent de +35,68 à −17,95 USD, soit −53,63 USD d’écart. Bilan : **−28,93 USD**. Même en ne comptant que les 20 retours à 0 ou +5 min, écart de −13,36 USD.
- Sur BTC seul, les 12 retours pèsent −17,77 USD ; sortir immédiatement les dégrade encore de 9,72 USD. Du 8 au 12 décembre, tous actifs confondus, 16 des 25 cassures repassent sous R (3 gagnantes, −39,32 USD). Sur les autres dates, 6 sur 23 le font (5 gagnantes, +20,89). Cette période a été repérée après coup. Le retour n’est donc pas synonyme d’échec définitif.

**Suite proposée :** examiner séparément les 60 entrées EMA seules, en particulier les SHORT XRP. Comparer la qualité du croisement au moment de la décision à celle des autres actifs, sans sélectionner une règle sur les sept SHORT XRP. Pas de changement des entrées, sorties, campagnes ou protections.

## Reproduction locale

Depuis la racine, packages compilés, Node 22.23.3 et SWI-Prolog. Vérification de la trace des 19 196 observations, des 48 ordres et des coûts des 22 sorties hypothétiques. `before` désigne les mesures de décision, `after` le chemin ultérieur et le résultat ; `early` contient exclusivement les comparaisons comptables. `stress` reprend le surcoût P2.0c de 4 pb par exécution.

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
const selected=g.orders.filter(o=>o.strategy==='breakout');assert.equal(selected.length,48);
const trades=base.trades.filter(t=>t.strategy==='breakout');assert.deepEqual(selected.map(o=>o.key).sort(),trades.map(t=>t.key).sort());
const events=selected.map(o=>{
 const {id,at,price}=o,r=grid.get(id+':'+at),series=input.candles[id],i=(at-series[0].start)/ms-1;
 assert.equal(o.side,'LONG');assert.equal(r.order.clientOrderId,o.order);assert.equal(r.order.limitPrice,price);assert.equal(r.dueAt,at+ms);
 assert(r.signals.some(s=>s.strategyId==='breakout'&&s.reasonCode==='BREAKOUT_UP'&&s.side==='BUY'));
 const candle=series[i],history=series.slice(i-20,i),snapshot=input.snapshots[id][i];
 assert.equal(history.length,20);assert.equal(snapshot.candleClosedAt,at-ms);assert.equal(candle.start,at-ms);
 const resistance=Math.max(...history.map(c=>c.high));
 const {atr,relativeVolume,trendStrength}=snapshot;assert.equal(atr,o.atr);assert(atr>0);
 assert(Math.abs(relativeVolume-candle.volume/(history.reduce((n,c)=>n+c.volume,0)/20))<1e-8);
 const {close,high,low}=candle,closePos=(close-low)/(high-low);
 assert(close>=resistance+0.12*atr&&relativeVolume>=0.9&&trendStrength>=18&&closePos>=0.65&&closePos<=1);
 const before={resistance,close,limit:price,excessBp:10000*(close-resistance)/resistance,excessAtr:(close-resistance)/atr,limitAtr:(price-resistance)/atr,relativeVolume,rangeAtr:(high-low)/atr,closePos,atrBp:o.atrBp};
 const t=trades.find(t=>t.key===o.key);assert.equal(t.entryAt,at+ms);assert.equal(t.entryPrice,price);assert.equal(t.pnl,o.net);
 const fills=grid.get(id+':'+t.entryAt).settlements.filter(s=>s.clientOrderId===o.order&&s.outcome==='FILLED');assert.equal(fills.length,1);assert.equal(fills[0].price,price);
 const path=series.slice(i+1,i+5).map((c,j)=>{assert.equal(c.start+ms,t.entryAt+j*ms);return c.close});assert.equal(path.length,4);
 const first=path.findIndex(p=>p<resistance),firstMin=first<0?null:first*5;
 return {key:o.key,id,decision:at,date:new Date(at).toISOString().slice(0,10),before,after:{path,firstMin,strictlyBeforeExit:first>=0&&t.entryAt+first*ms<Math.floor(t.exitAt/ms)*ms,exitAt:t.exitAt,reason:o.exit,net:t.pnl,stress:o.stress}};
});
const sum=(a,k)=>a.reduce((n,x)=>n+x.after[k],0);
function stats(a){return {n:a.length,wins:a.filter(x=>x.after.net>0).length,stops:a.filter(x=>x.after.reason==='PAPER_STOP_LOSS').length,net:sum(a,'net'),stress:sum(a,'stress')}}
const group=f=>Object.fromEntries(Object.entries(Object.groupBy(events,f)).map(([k,v])=>[k,stats(v)]));
const median=a=>{a.sort((x,y)=>x-y);return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2};
function contrast(a,k){const wins=a.filter(x=>x.after.net>0),losses=a.filter(x=>x.after.net<0);assert.equal(wins.length+losses.length,a.length);
 const pairs=wins.flatMap(w=>losses.map(l=>[w,l]));const score=ps=>ps.length?ps.reduce((n,[w,l])=>n+(1+Math.sign(w.before[k]-l.before[k]))/2,0)/ps.length:null;
 const same=pairs.filter(([w,l])=>w.id===l.id);return {winMedian:median(wins.map(x=>x.before[k])),lossMedian:median(losses.map(x=>x.before[k])),score:score(pairs),within:score(same),samePairs:same.length};}
const metrics=['excessBp','excessAtr','limitAtr','relativeVolume','rangeAtr','closePos','atrBp'];
const compare=a=>Object.fromEntries(metrics.map(k=>[k,contrast(a,k)]));
const period=x=>x.date>='2026-12-08'&&x.date<='2026-12-12'?'8-12':'rest';
const samples={all:events,...Object.groupBy(events,x=>x.id),...Object.groupBy(events,period)};
const total=stats(events);assert.equal(total.wins,31);assert.equal(total.stops,15);
const expected=input.products.reduce((n,id)=>n+base.groups[id+':LONG:breakout'].pnl,0);
assert(Math.abs(total.net-expected)<5e-8);
const early=[];
for(const e of events){
 const {firstMin,path,strictlyBeforeExit,net}=e.after;if(firstMin===null)continue;
 assert(strictlyBeforeExit);
 const t=trades.find(t=>t.key===e.key),at=t.entryAt+firstMin*60000;
 const r=grid.get(e.id+':'+at),mark=path[firstMin/5];
 assert.equal(r.positionQuantity,t.positionQuantity);assert.equal(r.dueAt,null);
 const intent=createOrderIntent({clientOrderId:e.key,decisionId:e.key,productId:e.id,strategyIds:['breakout'],side:'SELL',quantity:t.positionQuantity,type:'MARKET',limitPrice:null});assert(intent.ok);
 const x=executePaperOrder(r,intent.value,mark,at+1,{...input.broker,allowShort:true});assert(x.ok);assert.equal(x.value.portfolio.positionQuantity,0);
 const immediate=x.value.trade.realizedPnl,price=mark*(1-input.broker.slippageBps/10000);
 assert(Math.abs(immediate-((price-t.entryPrice)*t.positionQuantity-t.entryFee-price*t.positionQuantity*input.broker.feeBps/10000))<5e-8);
 early.push({key:e.key,at,firstMin,mark,net,immediate,delta:immediate-net});
}
console.log(JSON.stringify({datasetHash:input.datasetHash,trace,hashes,total,byAsset:group(x=>x.id),byPeriod:group(period),volume:group(x=>x.before.relativeVolume>=2?'spike':'ordinary'),first:group(x=>x.after.firstMin??'none'),beforeExit:group(x=>x.after.strictlyBeforeExit),contrast:Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,compare(v)])),events,early},null,2));
JS
cmp "$d/result.json" docs/analysis/evidence-paper-false-breakout-2026-12-20.json
```
