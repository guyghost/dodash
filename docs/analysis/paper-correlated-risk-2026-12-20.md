# P2.0p — Quel risque ajoutent les positions simultanées ?

**Conserver C sans réduction automatique de taille.** Trois épisodes de stops simultanés coûtent 30,61 USD, mais une réduction dès la troisième demande aurait économisé 3,80 USD sur ces épisodes pour 9,84 USD de gains nets sacrifiés ailleurs, à transactions constantes. Les entrées concernées sont trop rares pour conclure à une règle générale.

## Quand les pertes surviennent-elles ?

Sur 4 799 clôtures synchronisées, les 197 avec plusieurs positions sont toutes dans un seul sens. Le tableau attribue la variation de l'équité totale sur les cinq minutes suivantes au nombre de positions détenues au départ. Le risque est la baisse estimée depuis la valorisation à cette clôture jusqu'aux stops alors enregistrés, frais de sortie et glissement inclus. Il ne s'agit pas de la perte depuis l'entrée.

| Positions | Intervalles | Variation totale USD | Pire intervalle | Risque moyen | Risque maximal |
|---|---:|---:|---:|---:|---:|
| 1 | 713 | +54,01 | −7,78 | 3,62 | 11,35 |
| 2 | 156 | +67,06 | −8,29 | 8,11 | 18,31 |
| 3 | 39 | −7,96 | −18,02 | 10,06 | 23,54 |
| 4 | 2 | −1,87 | −1,94 | 11,39 | 11,41 |

Les intervalles commençant à plat apportent +8,61 USD, via les règlements d'entrée et leur valorisation. Ils complètent le net de 119,85 USD. Les 197 intervalles multiples rapportent +57,23 USD. À trois ou quatre, le total de −9,83 devient **+8,19** sans le seul intervalle du 9 décembre à 19:05 UTC. Les intervalles consécutifs ne sont pas indépendants. Ces variations incluent les nouvelles entrées et les sorties, pas seulement les mouvements des actifs déjà détenus.

## Trois épisodes de stops fixes simultanés

| Décembre 2026 UTC | LONG clôturés | Perte nette depuis l'entrée |
|---|---|---:|
| 9 à 19:05 | XRP, ETH, SOL | −16,13 USD |
| 12 à 12:40 | SOL, BTC | −6,78 USD |
| 12 à 23:05 | BTC, ETH | −7,69 USD |

Sept des 35 `PAPER_STOP_LOSS` représentent 23,1 % des 132,69 USD perdus sur ces stops. Les stops suiveurs et sorties `PRIOR_STOP` ne sont pas assimilés à des stops fixes. Deux autres paires sur des positions effectivement détenues ensemble sortent à dix minutes d'écart (SOL/BTC le 8, −12,08 USD) et trente minutes (ETH/BTC le 11, −5,01 USD). Trois autres paires d'actifs distincts à 60 minutes ou moins ne se chevauchent pas. Le fichier liste des paires : ne pas additionner les trois combinaisons du 9.

Le 9, XRP est décidé à 18:30, ETH et SOL à 18:35. Après la dernière demande, le risque projeté est de 9,45 USD. À 19:00, la baisse estimée jusqu'aux stops atteint 11,34 USD. À 19:05, les trois positions sortent pour une variation de **−18,02 USD en cinq minutes**, soit 6,69 USD de plus que prévu. Elles affichaient ensemble environ +1,89 USD avant la baisse, d'où la perte finale de 16,13 USD. Le franchissement des stops mérite une étude séparée.

## Quel rang est observable ?

Rang à la décision : un plus le nombre d'autres actifs en position ou réservés, dans l'ordre séquentiel du rejeu (BTC, ETH, SOL, XRP), au dernier état publié de chaque actif. Le calcul inclut les réservations avant de connaître leur issue. Rang à l'exécution : positions toujours présentes en fin de cycle plus nouvelles entrées, en conservant cet ordre pour les ex æquo. Sept paires d'entrées simultanées : l'ordre n'indique pas une priorité économique. Onze rangs changent entre décision et règlement. Sur 121 demandes, huit expirent ; seules les 113 exécutées figurent ci-dessous.

| Rang | Décisions exécutées | Gagnantes | Net USD | Entrées au règlement | Net USD |
|---|---:|---:|---:|---:|---:|
| 1 | 76 | 47 | 71,82 | 87 | 99,10 |
| 2 | 30 | 20 | 35,96 | 20 | 14,30 |
| 3 | 6 | 4 | 10,36 | 5 | 4,73 |
| 4 | 1 | 1 | 1,72 | 1 | 1,72 |

Ces montants couvrent la vie entière des transactions. Les 46 qui partagent au moins une clôture avec une autre position rapportent 35,06 USD ; les 67 autres, 84,79 USD. Ne pas ajouter ces chiffres aux variations par intervalle. Un rang élevé n'implique pas une perte, et la contribution d'une seule quatrième entrée n'est pas généralisable.

## Réduction de moitié : sensibilité comptable, pas une simulation dynamique

| Critère à la décision | Entrées touchées | Pertes simultanées évitées USD | Net sacrifié ailleurs USD | Net résultant USD |
|---|---:|---:|---:|---:|
| Rang ≥ 2 | 37 | 9,24 | 33,26 | 95,84 |
| Rang ≥ 3 | 7 | 3,80 | 9,84 | 113,81 |
| Risque projeté > 12 USD | 8 | 0,00 | 21,11 | 98,74 |

Le troisième critère est une sonde à deux budgets initiaux de 6 USD, pas un plafond simulé. Les huit entrées sont gagnantes. Le risque projeté additionne les baisses positives jusqu'aux stops des positions déjà connues et le risque de base des ordres réservés et proposé, en supposant leur exécution passive, puis une sortie avec 2 pb de glissement et 6 pb de frais. Les actifs non encore traités utilisent leur état précédent. Ce diagnostic reconstruit ces informations ; il ne suppose pas qu'une stratégie individuelle les reçoit déjà. Pic à la décision : 16,70 USD ; pic ultérieur du portefeuille ouvert : 23,54 USD le 6 à 00:20. Une hausse du gain latent peut aussi augmenter la distance au stop.

Chaque ligne divise le net des transactions sélectionnées par deux, prix, dates, frais proportionnels et autres décisions fixés. Aucun recalcul d'équité, d'admission, de risque ultérieur ou de drawdown. Il ne s'agit ni d'une garantie de perte maximale ni d'une validation indépendante. Avant de tester une nouvelle règle de taille, comparer l'écart entre stop et exécution des 35 sorties, en distinguant l'effet du prix de celui des frais.

## Reproduction des [mesures](evidence-paper-correlated-risk-2026-12-20.json)

Depuis la racine, mêmes prérequis que [P2.0n](paper-risk-allocation-audit-2026-12-20.md), plus Python 3 sans optimisation. Le rejeu C contrôle la trace commune aux [risques](evidence-paper-risk-allocation-audit-2026-12-20.json) et aux [sorties](evidence-paper-exit-cost-2026-12-20.json). Vérification séparée des positions avec le [registre C](evidence-paper-asset-entry-2026-12-20.json). `intervals` omet les cycles à plat aux deux extrémités, contrôlés à zéro. `summary` : pour les transactions, effectif, gagnantes, net, stops ; pour les intervalles et les demi-tailles, colonnes dans l'ordre des tableaux.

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
const read=k=>JSON.parse(readFileSync(`docs/analysis/evidence-paper-${k}-2026-12-20.json`));
const audit=read('risk-allocation-audit'), exits=read('exit-cost');
for(const a of [audit,exits])assert.equal(a.trace,trace);
const sum=a=>a.reduce((s,v)=>s+v,0), near=(a,b)=>assert(Math.abs(a-b)<1e-7);
const ids=input.products, step=input.intervalMs, book=new Map(), trades=[], decisions=[], intervals=[], fills=[];
const risk=(q,mark,stop)=>{const fill=stop*(1-Math.sign(q)*input.broker.slippageBps/1e4);return Math.max(0,q*(mark-fill)+Math.abs(q)*fill*input.broker.feeBps/1e4)};
const snapshot=()=>[...book.values()].filter(x=>x.q||x.reserved);
for(let i=0;i<rows.length;i+=ids.length){
 const group=rows.slice(i,i+ids.length),at=group[0].closeAt, prior=snapshot().filter(x=>x.q);
 assert.deepEqual(group.map(r=>r.productId),ids);let pnl=0;
 for(const r of group){
  assert.equal(r.closeAt,at);const id=r.productId,q=r.positionQuantity,old=book.get(id),bar=input.candles[id][input.warmup+i/ids.length];assert.equal(bar.start+step,at);
  pnl+=r.equity-(old?.equity??input.initialCapital);
  const peers=snapshot().filter(x=>x.id!==id),reserved=r.reservation;
  let t=old?.t;
  if(reserved){
   assert(!q);const a=[...audit.trades,...audit.expired].find(x=>x.at===at&&x.id===id);near(a.notional,reserved);
   const before=sum(peers.map(x=>x.risk)),sign=r.order.side==='BUY'?1:-1,avg=bar.close*(1+sign*input.broker.makerFeeBps/1e4);
   const stop=avg-sign*Math.max(avg*.005,1.8*bar.close*a.atrBp/1e4),planned=risk(sign*r.order.quantity,avg,stop);if(a.key)near(planned,a.risk);
   decisions.push({at,id,outcome:a.outcome,peers:peers.map(x=>[x.id,x.q?'open':'pending',x.at,x.risk]),before,planned,rank:peers.length+1});
   if(a.key){const e=exits.exits.find(x=>x.key===a.key);near(e.net,a.net);t={key:a.key,id,side:a.side,decision:at,entry:JSON.parse(a.key)[2],exit:e.at,reason:e.reason,net:a.net,rank:peers.length+1,priorRisk:before,planned,overlap:false};assert.equal(t.entry,at+step);trades.push(t)}
  }
  if(q&&!old?.q){assert.equal(t.entry,at);fills.push(t.key)}
  if(!q&&old?.q)assert([at,at+1].includes(old.t.exit));
  book.set(id,{id,at,q,reserved,t,equity:r.equity,risk:q?risk(q,bar.close,r.protection.stopLossPrice):reserved?decisions.at(-1).planned:0});
 }
 const live=snapshot().filter(x=>x.q);assert(new Set(live.map(x=>Math.sign(x.q))).size<=1);
 for(const x of live)if(live.length>1)x.t.overlap=true;
 if(live.length||prior.length)intervals.push({at,held:prior.length,pnl,open:live.length,risk:sum(live.map(x=>x.risk)),assets:live.map(x=>x.id)});else near(pnl,0);
}
assert.equal(decisions.length,121);assert.equal(new Set(fills).size,113);assert.equal(trades.length,113);
near(sum(intervals.map(x=>x.pnl)),c.portfolio.pnl);near(sum(trades.map(x=>x.net)),c.portfolio.pnl);
const stops=trades.filter(t=>t.reason==='PAPER_STOP_LOSS').sort((a,b)=>a.exit-b.exit),pairs=[];
for(const [i,x] of stops.entries())for(const y of stops.slice(i+1))if(y.exit-x.exit<=12*step&&x.id!==y.id)pairs.push({a:x.key,b:y.key,gapMin:(y.exit-x.exit)/60000,overlap:y.entry<x.exit-1,net:x.net+y.net});
assert.equal(stops.length,35);
for(let n=1;n<=4;n++)assert.equal(intervals.filter(x=>x.open===n).length,audit.counts[n]);
console.log(JSON.stringify({trace,decisions,trades,pairs,intervals},null,2));
JS
python3 - "$out" <<'PY'
import json, sys, collections
from pathlib import Path
x=json.load(open(sys.argv[1])); trades=x['trades']; bars=x['intervals']
c=json.loads(Path('docs/analysis/evidence-paper-asset-entry-2026-12-20.json').read_text())['arms']['C']
ids=['BTC-USD','ETH-USD','SOL-USD','XRP-USD']; byKey={v['key']:v for v in c['trades']}
assert len(byKey)==len(trades)==113
for t in trades:
    v=byKey[t['key']]; assert (v['entryAt'],v['exitAt'],v['pnl'])==(t['entry'],t['exit'],t['net'])
for b in bars:
    for offset,k in [(0,'open'),(300000,'held')]:
        at=b['at']-offset
        active=[v['productId'] for v in byKey.values() if v['entryAt']<=at<v['exitAt']//300000*300000]
        assert len(active)==b[k]
        if not offset: assert set(active)==set(b['assets'])
for t in trades:
    t['fillRank']=1+sum(v['entryAt']<=t['entry']<v['exitAt']//300000*300000 and (v['entryAt'],ids.index(v['productId']))<(t['entry'],ids.index(t['id'])) for v in byKey.values())
    assert t['overlap']==any(b['open']>1 and t['id'] in b['assets'] and t['entry']<=b['at']<t['exit']//300000*300000 for b in bars)
def net(ts): return sum(v['net'] for v in ts)
def stats(ts): return [len(ts),sum(v['net']>0 for v in ts),net(ts),sum(v['reason']=='PAPER_STOP_LOSS' for v in ts)]
stops=[v for v in trades if v['reason']=='PAPER_STOP_LOSS']; counts=collections.Counter(v['exit'] for v in stops)
cluster=[v for v in stops if counts[v['exit']]>1]
summary={'stops':stats(stops),'simultaneous':stats(cluster),'decision':{},'fill':{},'intervals':{},'half':{}}
for n in range(1,5):
    summary['decision'][n]=stats([v for v in trades if v['rank']==n]);summary['fill'][n]=stats([v for v in trades if v['fillRank']==n])
    risks=[b['risk'] for b in bars if b['open']==n];pnls=[b['pnl'] for b in bars if b['held']==n]
    summary['intervals'][n]=[len(risks),sum(pnls),min(pnls),sum(risks)/len(risks),max(risks)]
for label,f in [('rank2',lambda v:v['rank']>=2),('rank3',lambda v:v['rank']>=3),('above12',lambda v:v['priorRisk']+v['planned']>12)]:
    selected=[v for v in trades if f(v)];saved=-net([v for v in cluster if f(v)])/2
    summary['half'][label]=[len(selected),saved,net(selected)/2+saved,net(trades)-net(selected)/2]
x['summary']=summary
print(json.dumps(x,indent=2))
PY
```
