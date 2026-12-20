# P2.0f — Les 35 stop-loss du portefeuille C

[Sorties de C](paper-exit-cost-2026-12-20.md) · [Protocole, V3](../../models/paper-immediate-take-profit.md)

**Les LONG BTC finissent en stop-loss deux fois plus souvent que les autres positions : 12/23 (52,2 %) contre 23/90 (25,6 %).** Leurs 12 stops perdent 44,50 USD, mais leurs 11 gagnants rapportent 41,60 USD. Le solde est donc de **−2,90 USD**, et non de −44,50 USD. Rien ici ne mesure ce qu’aurait rapporté une position maintenue après le stop.

Du 28 novembre au 15 décembre 2026 UTC, sur 40 000 USD fictifs, on rapproche les [transactions de C, P2.0b](evidence-paper-asset-entry-2026-12-20.json), les [ordres et coûts d’entrée, P2.0c](evidence-paper-entry-cost-2026-12-20.json) et les [motifs de sortie, P2.0d](evidence-paper-exit-cost-2026-12-20.json). Le dénominateur est le nombre de **positions exécutées et closes** dans chaque groupe : 113 au total, pas les 121 ordres admis dont 8 expirés. Seul le motif final `PAPER_STOP_LOSS` compte comme stop dans cette note. Les 29 stops suiveurs et 15 `PRIOR_STOP` restent dans le dénominateur, sans reclassement.

## Fréquence et résultat par actif et sens

Montants en USD, après commissions des deux jambes et glissement intégré aux prix. Le net total comprend **toutes** les sorties : 35 stops perdants (−132,69), 72 gains (+262,74) et 6 autres pertes (−10,20). Les arrondis sont faits après agrégation.

| Groupe | Stops / positions | Fréquence | Net des stops | Gagnants | Net total |
|---|---:|---:|---:|---:|---:|
| BTC LONG | 12/23 | 52,2 % | −44,50 | 11 | −2,90 |
| BTC SHORT | 3/8 | 37,5 % | −9,15 | 5 | +1,82 |
| ETH LONG | 4/23 | 17,4 % | −15,82 | 17 | +39,04 |
| ETH SHORT | 3/11 | 27,3 % | −7,63 | 8 | +5,30 |
| SOL LONG | 4/18 | 22,2 % | −21,32 | 14 | +37,36 |
| SOL SHORT | 3/9 | 33,3 % | −6,13 | 6 | +14,79 |
| XRP LONG | 3/14 | 21,4 % | −16,05 | 9 | +31,14 |
| XRP SHORT | 3/7 | 42,9 % | −12,09 | 2 | −6,69 |
| **C** | **35/113** | **31,0 %** | **−132,69** | **72** | **+119,85** |

Les LONG BTC représentent 20,4 % des positions mais 34,3 % des stops. Aux prix exécutés, ils gagnent 6,63 USD avant 9,53 de commissions. Les 90 autres positions gagnent 122,75 USD net, dont 61 gagnantes. La fréquence ne résume pas le résultat : les SHORT XRP ont moins de stops en proportion que les LONG BTC, mais un déficit plus élevé sur seulement sept positions.

## Stratégie d’entrée et concentration

| Stratégie | Stops / positions | Fréquence | Net des stops | Gagnants | Net total |
|---|---:|---:|---:|---:|---:|
| EMA seule | 20/60 | 33,3 % | −65,46 | 36 | +36,24 |
| Breakout seul | 15/48 | 31,3 % | −67,23 | 31 | +56,43 |
| Breakout et EMA | 0/5 | 0,0 % | 0,00 | 5 | +27,18 |

Les deux stratégies seules ont des fréquences proches. Sur BTC LONG, le breakout seul concentre 9 des 12 stops (−40,10 USD), mais aussi 18 des 23 entrées : 9/18 contre 3/5 pour l’EMA seule. Leurs nets respectifs sont −2,13 et −0,77 USD. Cinq confluences sans perte sur l’ensemble de C ne démontrent pas une protection.

- **Dates UTC de décision d’entrée.** Du 8 au 12 décembre, 42 positions concentrent 22 des 35 stops (−84,83 USD). Avec les 17 gagnants et les autres pertes, le groupe finit à −28,54 USD. Le 9 seul, malgré 4 stops sur 13, il gagne 23,41 USD. Les 5 et 6 décembre, les 15 positions sont gagnantes (+81,76 USD). On attribue ici le trade entier à sa décision, pas la variation journalière du portefeuille.
- **Amplitude connue à la décision.** Dans les [classes ATR déjà définies en P2.0c](paper-entry-cost-2026-12-20.md), on observe 5/12 stops de 9 à moins de 18 pb (net total −7,81 USD), 23/64 de 18 à moins de 36 pb (+33,11) et 7/37 à partir de 36 pb (+94,55). Aucune entrée sous 9 pb. La classe qui cumule le plus de stops reste bénéficiaire.

## Délai entre exécution de l’entrée et stop

Sur les 35 stops, **médiane 45 minutes**, de 5 à 410 minutes. Trois surviennent dès la première bougie suivante, 17 au plus tard à 30 minutes et 25 au plus tard à 60 minutes. La médiane des 12 LONG BTC est de 55 minutes, contre 30 pour les 23 autres stops. On décompte les bougies de cinq minutes jusqu’à la clôture de sortie, sans la milliseconde technique d’exécution MARKET. Ce n’est ni l’heure exacte du franchissement intrabougie ni une probabilité de stop pour une position encore ouverte.

Ces observations portent sur une archive déjà explorée. Les positions partagent des mouvements de marché et les groupes se recoupent. Le motif de sortie et le délai ne sont connus qu’après l’entrée. Soustraire les pertes ne reconstitue ni le risque sans protection ni les entrées qui auraient suivi. **Aucun nouveau filtre, aucun changement des stops.**

## Reproduction en lecture seule

Depuis la racine avec Node 22.23.3, sans dépendances, réseau ni rejeu. Les empreintes portent sur les trois fichiers complets. La clé commune identifie l’actif, le sens, l’heure et le prix d’exécution de l’entrée. Les contrôles vérifient l’appariement un à un et les comptes avant agrégation.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
function lire(nom, sha) {
  const buf = readFileSync(`docs/analysis/evidence-paper-${nom}-2026-12-20.json`);
  assert.equal(createHash('sha256').update(buf).digest('hex'), sha);
  return JSON.parse(buf);
}
const b = lire('asset-entry', 'ea4e2e69aa29b6f1bdc6317d4cef43a7c67b1a4f37e38fe61b0f5e2285029301');
const c = lire('entry-cost', '54faed4846da28e33362436b9b61a022f428caf5718e367f8cf11c7eb430b707');
const d = lire('exit-cost', '2219821a915ed589b7bf10088674572f127bc0b55626df79dab3f0631e28893a');
const C = b.arms.C;
for (const f of [c,d]) {
  assert.equal(f.datasetHash, b.reference.datasetHash);
  assert.equal(f.trace, C.traceHashes.replay);
}
function index(liste) {
  const m = new Map(liste.map(x => [x.key,x]));
  assert.equal(m.size, liste.length);
  assert.equal(m.size, 113);
  return m;
}
const entrees = index(c.orders.filter(o => o.outcome === 'FILLED'));
assert.equal(c.orders.filter(o => o.outcome === 'EXPIRED').length, 8);
const sorties = index(d.exits);
const lignes = [...index(C.trades).values()].map(t => {
  const e = entrees.get(t.key), s = sorties.get(t.key);
  assert(t.closed && e && s);
  assert.equal(t.key, JSON.stringify([e.id,e.side,e.decision+b.reference.intervalMs,e.p]));
  assert.deepEqual([s.id,s.side,s.at,s.entryFee,s.exitFee,s.net],
                   [t.productId,t.side,t.exitAt,t.entryFee,t.exitFee,t.pnl]);
  assert.deepEqual([e.strategy,e.fees,e.pnl],[t.strategy,t.fees,t.pnl]);
  const stop = s.reason === 'PAPER_STOP_LOSS';
  if (stop) {
    assert.equal(s.type,'MARKET');
    assert.equal((s.at-t.entryAt)%b.reference.intervalMs,1);
    assert(e.pnl<0);
  }
  return {...e, stop, min:(s.at-t.entryAt-1)/60000,
          jour:new Date(e.decision).toISOString().slice(0,10)};
});
const somme = (a,k) => a.reduce((n,t) => n+t[k],0);
const stops = a => a.filter(t => t.stop);
assert.equal(stops(lignes).length,35);
assert(Math.abs(somme(lignes,'pnl')-C.portfolio.pnl)<5e-8);
const usd = (a,k='pnl') => somme(a,k).toFixed(2);
function bilan(a) {
  const s = stops(a), g = a.filter(t => t.pnl>0);
  const m = s.map(t => t.min).sort((x,y) => x-y), i = m.length;
  return {n:a.length, stops:i, pct:(100*i/a.length).toFixed(1), netStops:usd(s),
    gagnants:g.length, netGains:usd(g), brut:usd(a,'gross'), frais:usd(a,'fees'), net:usd(a),
    mediane:i ? (m[(i-1)>>1]+m[i>>1])/2 : null, delais:m.join(',')};
}
const sens = t => t.id+' '+t.side;
const btc = t => sens(t)==='BTC-USD LONG';
console.log('C',bilan(lignes));
console.log('Autres pertes',bilan(lignes.filter(t => !t.stop && t.pnl<0)));
for (const [nom,a] of Object.entries(Object.groupBy(lignes.filter(btc),t=>t.strategy)))
  console.log('BTC LONG',nom,bilan(a));
for (const [debut,fin] of [['2026-12-05','2026-12-06'],['2026-12-08','2026-12-12']])
  console.log(debut,fin,bilan(lignes.filter(t => t.jour>=debut && t.jour<=fin)));
for (const m of [5,30,60]) console.log('Au plus',m,'min',stops(lignes).filter(t=>t.min<=m).length);
for (const cle of [sens, t=>t.strategy, t=>btc(t)?'BTC LONG':'reste', t=>t.band, t=>t.jour]) {
  for (const [nom,a] of Object.entries(Object.groupBy(lignes,cle)))
    console.log(nom, JSON.stringify(bilan(a)));
}
JS
```
