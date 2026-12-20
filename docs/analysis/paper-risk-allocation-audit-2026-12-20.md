# P2.0n — Capital et risque réellement mobilisés par C

**C dimensionne déjà les entrées selon le risque.** Les quatre poches de 10 000 USD ne sont pas quatre positions de 10 000 USD. La [politique](../../models/paper-signal-policy.ts) limite le notionnel à 2 500 USD et au budget de risque (6 pb de l’équité de la poche à plat, minimum 2 USD) divisé par la distance relative du stop (maximum de 50 pb et de 1,8 ATR). [MAX](../../packages/allocator/src/allocator.ts) utilise aussi la taille suggérée pondérée par la confiance. Seules 19 des 113 entrées exécutées atteignent le plafond de risque.

## Rentabilité et risque de base

| Actif | Entrées | Notionnel d’entrée cumulé USD | Net USD | Net / entrées (pb) | Risque moyen au stop USD | Risque estimé > budget | Perte réalisée > budget |
|---|---:|---:|---:|---:|---:|---:|---:|
| BTC | 31 | 18 762,62 | −1,08 | −0,58 | 4,02 | 3 | 1 |
| ETH | 34 | 20 615,38 | 44,34 | 21,51 | 4,20 | 6 | 0 |
| SOL | 27 | 14 840,91 | 52,15 | 35,14 | 4,45 | 8 | 2 |
| XRP | 21 | 12 508,90 | 24,45 | 19,55 | 4,35 | 4 | 2 |
| Total | 113 | 66 727,81 | 119,85 | 17,96 | 4,24 | 21 | 5 |

Le ratio en points de base divise le net après coûts par les seuls notionnels d’ouverture, réutilisations comprises. Ce n’est pas un rendement sur les 40 000 USD ni une annualisation. Le rapport net / somme des risques de base est de 0,25 USD par dollar risqué. Les 21 entrées au-dessus du budget théorique rapportent ensemble 73,91 USD : les réduire peut coûter des gains.

`stop` est le stop de base calculable à la décision avec l’ATR disponible, l’entrée passive au prix de clôture et le prix de revient frais inclus. `actualStop` est la protection effectivement enregistrée au règlement : déjà plus stricte dans quatre cas. `risk` simule une sortie exactement au stop de base avec 2 pb de glissement défavorable et 6 pb de commission. Les 21 dépassements théoriques incluent les 19 entrées au plafond et deux juste en dessous. Le risque estimé va de 0,88 à 6,70 USD ; la pire perte réelle atteint 8,16 USD. Une seule des cinq pertes au-delà du budget fait partie des 21 dépassements théoriques. Un stop n’impose pas un prix de sortie garanti.

## Expositions et simultanéité

Sur 4 799 clôtures synchronisées, 3 889 sans position, 713 avec une, 156 avec deux, 39 avec trois et deux avec quatre. En moyenne, 143,59 USD de positions ouvertes (0,359 % du capital, 757,26 USD si au moins une position est ouverte) et 14,78 USD de réservations d’entrée. Pic des positions : 2 089,36 USD ; avec réservations : 2 255,18 USD en fin de cycle et 2 260,99 USD au maximum entre produits, pour une limite globale de 20 000 USD. Il s’agit d’exposition brute, pas du solde de trésorerie disponible.

| Paire | Corrélation des rendements 5 min | Intervalles exposés ensemble | Corrélation signée sur ces intervalles |
|---|---:|---:|---:|
| BTC / ETH | 0,892 | 60 | 0,854 |
| BTC / SOL | 0,832 | 39 | 0,754 |
| BTC / XRP | 0,836 | 27 | 0,796 |
| ETH / SOL | 0,855 | 45 | 0,883 |
| ETH / XRP | 0,816 | 37 | 0,929 |
| SOL / XRP | 0,868 | 77 | 0,928 |

À chacune des 197 clôtures avec plusieurs positions (4,1 % des clôtures), elles sont **toutes dans le même sens**. Corrélations de Pearson sur les variations relatives des clôtures ; pour l’exposition conjointe, signe de la quantité détenue à la clôture précédente, sans pondération par la taille. Ce ne sont pas des corrélations de PnL exécuté. Les fenêtres se recouvrent et les observations successives ne sont pas indépendantes. Le faible taux d’utilisation moyen ne justifie donc pas un relèvement du levier.

## Reproduction des [mesures et entrées](evidence-paper-risk-allocation-audit-2026-12-20.json)

Racine, dépendances construites, Node 22.23.3 et SWI-Prolog. Contrôles contre la trace C, les 121 réservations, les règlements et le portefeuille consolidé.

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
const {computePaperRiskBasedAllocationBounds:bounds,DEFAULT_PAPER_SIGNAL_POLICY:cfg}=await import('./models/dist/index.js');
const ids=input.products,series={},trades=[],orders=[],grid=new Map(rows.map(r=>[r.productId+':'+r.closeAt,r]));
const sum=a=>a.reduce((s,v)=>s+v,0),mean=a=>sum(a)/a.length;
const near=(a,b)=>assert(Math.abs(a-b)<1e-7,`${a} != ${b}`);
const {feeBps,slippageBps}=input.broker;
for(const id of ids){const bars=input.candles[id];series[id]=[];
 for(let i=input.warmup;i<bars.length;i++){
 const {close,start}=bars[i],at=start+input.intervalMs,r=grid.get(id+':'+at),q=r.positionQuantity,prev=series[id].at(-1)?.q??0;
 const ret=close/bars[i-1].close-1;
 series[id].push({at,q,ret,prev,exposure:Math.abs(q)*close,reserved:r.reservation});
 if(!r.reservation)continue;
 assert.equal(q,0);const atr=input.snapshots[id][i].atr;
 const cap=bounds({allowPaperShort:true,riskBudgetSizing:true,cash:r.cash,positionQuantity:q,lastClose:close,maxDecisionNotional:input.maxDecisionNotional,atr,risk:input.risk}).effectiveMaxDecisionNotional;
 const budget=Math.max(cfg.minRiskBudgetUsd,r.cash*cfg.riskBudgetEquityRatio),distance=Math.max(input.risk.stopLossBps/10000,atr*input.risk.atrStopLossMultiple/close,cfg.minStopDistancePct);
 near(cap,Math.min(input.maxDecisionNotional,budget/distance));const notional=r.order.quantity*close;near(notional,r.reservation);assert(notional<=cap+1e-7);
 const next=grid.get(id+':'+r.dueAt),f=next.settlements.find(x=>x.clientOrderId===r.order.clientOrderId);
 const m={id,at,atrBp:atr/close*10000,budget,cap,notional,limited:Math.abs(cap-notional)<1e-7,planned:notional*distance,outcome:f.outcome};orders.push(m);
 if(f.outcome==='EXPIRED')continue;
 const t=c.trades.find(t=>t.productId===id&&t.entryAt===f.executedAt);assert(t);near(t.entryPrice,f.price);near(f.price,close);near(f.quantity,Math.abs(t.positionQuantity));
 const sign=Math.sign(t.positionQuantity),{averagePrice:A,stopLossPrice:actualStop}=f.protection;
 near(A,close+sign*f.fee/f.quantity);const S=A-sign*Math.max(A*.005,atr*1.8);assert((actualStop-S)*sign>=-1e-7);
 const fill=S*(1-sign*slippageBps/10000),risk=f.quantity*(sign*(A-fill)+fill*feeBps/10000);
 near(t.pnl,t.positionQuantity*(t.exitPrice-t.entryPrice)-t.fees);
 trades.push({...m,key:t.key,side:t.side,stop:S,actualStop,risk,net:t.pnl,fees:t.fees,over:risk>budget,lossOver:-t.pnl>budget});
 }}
assert.equal(orders.length,121);assert.equal(trades.length,113);near(sum(trades.map(t=>t.net)),c.portfolio.pnl);
const n=series[ids[0]].length,counts=[0,0,0,0,0],book=[];
for(let i=0;i<n;i++){const s=ids.map(id=>series[id][i]);const at=s[0].at;assert(s.every(x=>x.at===at));const live=s.filter(x=>x.q);counts[live.length]++;
 const exposure=sum(s.map(x=>x.exposure)),reserved=sum(s.map(x=>x.reserved));near(exposure+reserved,grid.get(ids.at(-1)+':'+at).grossExposure);book.push({at,exposure,reserved,gross:exposure+reserved,aligned:live.length>1&&live.every(x=>x.q*live[0].q>0)});}
near(mean(book.map(x=>x.exposure)),c.portfolio.meanGrossExposure*40000);
function corr(p){if(p.length<2)return null;const x=mean(p.map(v=>v[0])),y=mean(p.map(v=>v[1]));return sum(p.map(([a,b])=>(a-x)*(b-y)))/Math.sqrt(sum(p.map(([a])=>(a-x)**2))*sum(p.map(([,b])=>(b-y)**2)))}
const pairs=[];for(const [j,id] of ids.entries())for(const other of ids.slice(j+1)){
 const all=series[id].map((x,i)=>[x,series[other][i]]),both=all.filter(([x,y])=>x.prev&&y.prev);
 pairs.push({id,other,all:corr(all.map(([x,y])=>[x.ret,y.ret])),overlap:both.length,same:both.filter(([x,y])=>x.prev*y.prev>0).length,signed:corr(both.map(([x,y])=>[Math.sign(x.prev)*x.ret,Math.sign(y.prev)*y.ret]))});}
const products=ids.map(id=>{const s=series[id];return {id,active:s.filter(x=>x.q).length,mean:mean(s.map(x=>x.exposure)),max:Math.max(...s.map(x=>x.exposure)),reserved:mean(s.map(x=>x.reserved))}});
const peak=k=>book.reduce((a,b)=>a[k]>b[k]?a:b);
console.log(JSON.stringify({trace,n,counts,aligned:book.filter(x=>x.aligned).length,peak:peak('exposure'),peakGross:peak('gross'),peakSequential:Math.max(...rows.map(r=>r.grossExposure)),products,pairs,expired:orders.filter(m=>m.outcome==='EXPIRED'),trades},null,2));
JS
cmp "$out" docs/analysis/evidence-paper-risk-allocation-audit-2026-12-20.json
```
