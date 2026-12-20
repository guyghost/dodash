# P2.0c — La volatilité avant l’ordre couvre-t-elle les coûts ?

**Ne pas instaurer de minimum d’ATR sur cet échantillon.** Les entrées de faible amplitude perdent de l’argent en moyenne, mais une seule journée inverse le constat. Et les quatre LONG BTC de ce groupe gagnent ensemble 0,52 USD. Le diagnostic ne justifie donc pas ce filtre pour résoudre le [problème de coût sur BTC](paper-asset-entry-2026-12-20.md).

## Ce qu’on savait avant l’exécution

[Portefeuille C](paper-abc-assets-2026-12-20.md), 40 000 USD fictifs, du 28 novembre au 15 décembre 2026 UTC. Sur les 19 196 observations, 121 ordres d’entrée passifs admis à plat : 113 exécutés, 8 expirés. Ni les signaux éliminés en amont ni les ordres de sortie ne sont comptés comme entrées.

- [Coûts simulés](../../packages/backtest/scripts/parity-config.ts) : 1 point de base (pb) à l’entrée passive. Une sortie passive coûte 1 pb ; une sortie au marché 6 pb de commission + 2 pb de glissement. On retient **9 pb** comme budget aller-retour prudent, à notionnel constant, pas comme frais réels ni comme plafond garanti. 79 sorties au marché et 34 passives constatées après coup. Les prix exécutés intègrent déjà le glissement.
- À la clôture qui produit l’ordre, `ATR en pb = 10 000 × ATR(14) / prix limite`. La bougie d’exécution, cinq minutes plus tard, ne sert pas au classement. Les classes comparent cette amplitude récente à 1, 2 et 4 fois le budget. Il s’agit d’une lecture descriptive, pas d’un seuil validé. L’ATR n’indique ni la direction ni le gain attendu.
- Objectif indicatif au prix limite : `max(105 pb, 2,5 × ATR en pb)` selon les [paramètres effectifs à cinq minutes](../../models/paper-signal-policy.ts) et la [protection](../../models/paper-position-protection.ts). Il va de 105 à 222,62 pb. Comparer le seul objectif aux 9 pb accepterait les 121 ordres. Ce calcul n’est pas la cible réellement fixée après exécution et ne tient pas compte de la probabilité d’atteinte.

## Résultats en USD

| ATR à la décision | Ordres | Exécutés | Gagnants | Avant commissions | Commissions | Net | Net à +4 pb par exécution |
|---|---:|---:|---:|---:|---:|---:|---:|
| < 9 pb | 0 | 0 | — | — | — | — | — |
| 9 à < 18 pb | 17 | 12 | 4 | −3,99 | 3,81 | −7,81 | −13,62 |
| 18 à < 36 pb | 67 | 64 | 38 | +55,24 | 22,13 | +33,11 | +2,25 |
| ≥ 36 pb | 37 | 37 | 30 | +104,45 | 9,90 | +94,55 | +77,80 |
| **Total** | **121** | **113** | **72** | **+155,70** | **35,85** | **+119,85** | **+66,43** |

Le surcoût retranche 0,0004 × la somme des notionnels d’entrée et de sortie, sans rejouer les ordres. Arrondis après calcul. Les commissions ne transforment individuellement aucun gain brut positif en perte ; leur cumul suffit néanmoins à rendre les LONG BTC déficitaires.

### Pourquoi ne pas filtrer maintenant ?

1. **Sous 18 pb**, sept trades décidés le 12 décembre perdent 12,16 USD. Les cinq autres gagnent ensemble 4,35 USD. Les trois trades XRP du groupe perdent 7,34 USD. Ce ne sont pas douze observations indépendantes.
2. **À partir de 36 pb**, 37 trades produisent 78,9 % du net. Les entrées des 5 et 6 décembre contribuent à hauteur de 78,32 USD ; le reste gagne 16,23 USD. Les sept trades BTC de cette classe perdent 4,37 USD. La relation n’est pas uniforme.
3. **LONG BTC** : +0,52 USD sur quatre trades sous 18 pb, −1,82 sur treize entre 18 et 36 pb et −1,60 sur six au-dessus ou à 36 pb. Vingt sorties sur vingt-trois se font au marché. Les 23 trades rapportent 6,63 USD avant 9,53 de commissions. **Prochaine analyse :** distinguer les sorties de protection obligatoires des sorties ordinaires, puis mesurer ce que coûtent les secondes. Ne pas retarder les protections pour économiser une commission.

Les contributions par date regroupent le résultat complet du trade par date UTC de décision, pas la variation journalière de valeur. Retrancher un groupe ne simule ni les entrées de remplacement ni la nouvelle trajectoire du portefeuille. Aucune règle de trading ajoutée, aucune période prospective consultée.

## Reproduction hors ligne

[Détail des 121 ordres](evidence-paper-entry-cost-2026-12-20.json). Depuis la racine, packages compilés, Node 22.23.3 et SWI-Prolog local. Vérifier la trace de C et la jointure univoque avec les 113 trades de P2.0b. Les classes sont formées avant la jointure avec les résultats.

```sh
d=$(mktemp -d)
node --input-type=module > "$d/result.json" <<'JS'
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {ABC_PROTOCOL,resolveEffectivePaperProtectionRisk} from './models/dist/index.js';
const root=new URL('./packages/backtest/',import.meta.url).href;
const hook=registerHooks({resolve(s,c,next){return next(c.parentURL?.startsWith(root)&&s.startsWith('.')&&s.endsWith('.js')?s.slice(0,-3)+'.ts':s,c)}});
const {replayAbcEconomic}=await import('./packages/backtest/scripts/parity-replay.ts');hook.deregister();
const {input,rows}=await replayAbcEconomic('C',ABC_PROTOCOL.arms.C.configHash);
const prior=JSON.parse(readFileSync('docs/analysis/evidence-paper-asset-entry-2026-12-20.json'));
const c=prior.arms.C,hash=createHash('sha256');for(const r of rows)hash.update(JSON.stringify(r)+'\n');
assert.equal(hash.digest('hex'),c.traceHashes.replay);assert.equal(input.datasetHash,prior.reference.datasetHash);
const {intervalMs:ms,broker}=input,risk=resolveEffectivePaperProtectionRisk(ms,input.risk,input.policy);
const budget=broker.makerFeeBps+broker.feeBps+broker.slippageBps;assert.equal(budget,9);
const orders=rows.filter(r=>r.positionQuantity===0&&r.dueAt!==null).map(r=>{
 const id=r.productId,p=r.order.limitPrice,index=(r.closeAt-input.candles[id][0].start)/ms-1;
 const snapshot=input.snapshots[id][index];assert.equal(snapshot.candleClosedAt,r.closeAt-ms);
 assert.equal(r.order.type,'LIMIT');assert.equal(r.admission,'APPROVED');assert.equal(r.dueAt,r.closeAt+ms);
 const atrBp=10000*snapshot.atr/p,ratio=atrBp/budget;assert(Number.isFinite(ratio)&&ratio>0);
 return {id,side:r.order.side==='BUY'?'LONG':'SHORT',decision:r.closeAt,order:r.order.clientOrderId,p,atrBp,ratio,targetBp:Math.max(risk.takeProfitBps,risk.atrTakeProfitMultiple*atrBp),band:ratio<1?'<1':ratio<2?'1-2':ratio<4?'2-4':'4+'};
});
const remaining=new Map(c.trades.map(t=>[t.key,t]));
for(const o of orders){
 const fills=rows.filter(r=>r.productId===o.id&&r.closeAt===o.decision+ms).flatMap(r=>r.settlements.filter(f=>f.clientOrderId===o.order&&f.parentClose===o.decision));
 assert.equal(fills.length,1);const [f]=fills;o.outcome=f.outcome;if(f.outcome!=='FILLED')continue;
 assert.equal(f.price,o.p);assert.equal(f.executedAt,o.decision+ms);
 const key=JSON.stringify([o.id,o.side,f.executedAt,f.price]),t=remaining.get(key);assert(remaining.delete(key));
 const volume=(t.entryPrice+t.exitPrice)*Math.abs(t.positionQuantity);
 Object.assign(o,{key,strategy:t.strategy,fees:t.fees,pnl:t.pnl,gross:t.pnl+t.fees,stress:t.pnl-.0004*volume,exitFeeBp:Math.round(10000*t.exitFee/(t.exitPrice*Math.abs(t.positionQuantity)))});
}
assert.equal(remaining.size,0);
function describe(list){const ts=list.filter(o=>o.outcome==='FILLED'),sum=k=>ts.reduce((n,t)=>n+t[k],0);
 return {orders:list.length,filled:ts.length,wins:ts.filter(t=>t.pnl>0).length,gross:sum('gross'),fees:sum('fees'),net:sum('pnl'),stress:sum('stress'),market:ts.filter(t=>t.exitFeeBp===broker.feeBps).length,flipped:ts.filter(t=>t.gross>0&&t.pnl<=0).length};}
const group=fn=>Object.fromEntries(Object.entries(Object.groupBy(orders,fn)).map(([k,v])=>[k,describe(v)]));
const total=describe(orders);assert(Math.abs(total.net-c.portfolio.pnl)<5e-8);assert(Math.abs(total.stress-c.netPlus4bp)<5e-8);
console.log(JSON.stringify({datasetHash:input.datasetHash,trace:c.traceHashes.replay,budget,total,bands:group(o=>o.band),direction:group(o=>o.id+':'+o.side),orders},null,2));
JS
cmp "$d/result.json" docs/analysis/evidence-paper-entry-cost-2026-12-20.json
```
