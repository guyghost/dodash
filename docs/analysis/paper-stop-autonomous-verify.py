"""Independent read-only checks for the two P2.1z synthetic fixtures, not a launch gate."""
from collections import Counter
from contextlib import closing
from decimal import Decimal as D
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import sys


GENESIS = "0c19ace99da880c3d804b5f85990519da37c14d28fd3c6b45cce904bd23aabc3"
PRODUCTS = ("BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD")
DAY = 86_400_000


def near(actual, expected):
    assert abs(D(actual) - D(expected)) <= D('1e-9')


def digest(text):
    return sha256(text.encode()).hexdigest()


def verify(db, path):
    # Use the original JSON bytes for both hash chains. Parse decimal amounts
    # separately: JS binary floats and its serialization are not the price oracle.
    assert db.execute('pragma integrity_check').fetchall() == [('ok',)]
    assert not db.execute('pragma foreign_key_check').fetchall()
    count, end_root, owner, final, confirmed, seal, _ = db.execute(
        'select seq,root,owner,state,ackSeq,ackRoot,time from autonomous_head'
    ).fetchone()
    end = json.loads(final)
    assert end['simulated'] and end['status'] == 'ended' and not owner
    assert end['code'] == 'COMPLETE' and not end['owner'] and not end['inFlight']
    assert end['mode'] in ('DAY', 'CONTINUOUS')
    segments = 1 if end['mode'] == 'DAY' else 2
    assert end['segment'] == segments and confirmed == count - 1
    start = end['startAt']
    assert end['endAt'] == start + segments * DAY
    assert db.execute('select count(*) from autonomous_ack').fetchone()[0] == confirmed
    attempts = set(db.execute('select family,product,slot from autonomous_attempt'))
    sales = set(db.execute('select product,enteredAt,seq,hash from autonomous_sale'))
    root = ack = GENESIS
    cash = dict.fromkeys(PRODUCTS, D(10000))
    fees = dict.fromkeys(PRODUCTS, D(0))
    qty = dict.fromkeys(PRODUCTS, D(0))
    due, entered, stop = {}, {}, {}
    stats = Counter()
    candidate = finish = None
    n = last = rotations = 0
    contacts = []
    for seq, tip, event, state, payload, receipt, time, stamp in db.execute('''
        select l.seq,l.root,l.event,l.state,l.payload,a.root,a.time,a.seal
        from autonomous_log l left join autonomous_ack a using(seq) order by l.seq
    '''):
        n += 1
        assert n == seq
        prior = root
        root = digest(f'["{prior}",{seq},{event},{state},{payload}]')
        assert root == tip
        e, s, p = [json.loads(v, parse_float=D) for v in (event, state, payload)]
        kind = e['type']
        assert last <= e['now'] == s['lastAt']
        last = e['now']
        if seq <= confirmed:
            assert time == last and receipt == root
            ack = digest(f'["{ack}",{seq},"{root}",{time}]')
            assert ack == stamp
        else:
            assert kind == 'RECONCILED' and receipt is None and state == final
            assert p == dict(early=finish, cold=finish, ackRoot=ack, closed=True)
        if kind == 'SIMULATE':
            assert seq == 1 and p['source'] == 'SYNTHETIC' and p['arm'] == 'C'
        elif kind == 'RESULT':
            slot = start + e['revision'] * 300000 + 60000
            attempts.remove(('CANDLE', e['productId'], slot))
            assert e['revision'] == stats['publications'] + 1
            assert slot <= e['sentAt'] <= slot + 500
            assert e['sentAt'] <= e['receivedAt'] <= e['sentAt'] + 30000
            assert len(p['raw']) == (201 if e['revision'] == 1 else 2)
            stats['candles'] += 1
            stats['rows'] += len(p['raw'])
        elif kind == 'CANDIDATE':
            assert candidate is None
            candidate = p['step']['decisions']
            assert tuple(r['productId'] for r in candidate) == PRODUCTS
            stats['decisions'] += len(candidate)
        elif kind == 'PUBLISH':
            stats['publications'] += 1
            close = start + stats['publications'] * 300000
            assert candidate and close + 60000 <= last < close + 110000
            assert p['book']['closeAt'] == close
            assert all(t >= last for t in due.values())
            if e['merged']:
                stats['rejected'] += 1
            else:
                for row in candidate:
                    product = row['productId']
                    for fill in row['settlements']:
                        if fill['outcome'] != 'FILLED':
                            continue
                        # Only passive buys in these fixtures. No invented exits.
                        assert qty[product] == 0 and fill['protection']['side'] == 'LONG'
                        q, price = fill['quantity'], fill['price']
                        fee = q * price * D('0.0001')
                        near(fill['fee'], fee)
                        qty[product] = q
                        cash[product] -= q * price + fee
                        fees[product] += fee
                        entered[product] = fill['executedAt']
                        due[product] = ((last + 5999) // 5000) * 5000
            candidate = None
            for product in due:
                stop[product] = p['book']['pockets'][product]['protection']['stopLossPrice']
        elif kind == 'BOOK':
            product, slot = e['productId'], e['slotAt']
            attempts.remove(('L2', product, slot))
            assert due[product] == slot < end['endAt']
            assert slot <= e['sentAt'] <= slot + 500
            assert e['sentAt'] <= e['receivedAt'] <= slot + 2000
            stats['books'] += 1
            stats['shared'] += int(slot % 15000 == 0)
            bids = p['raw']['levels'][0]
            assert D(bids[0]['px']) == e['bid']
            if e['bid'] > stop[product]:
                assert not p['fill']
                due[product] += 5000
                continue
            sales.remove((product, entered[product], seq, e['fillHash']))
            del due[product]
            stats['sales'] += 1
            contacts.append((product, stats['publications'], e['receivedAt'] - s['closeAt']))
            assert len(bids) == 2 and 0 < D(bids[0]['sz']) < qty[product]
            q = left = qty[product]
            value = D(0)
            for bid in bids:
                size = min(left, D(bid['sz']))
                value += size * D(bid['px'])
                left -= size
            assert q > 0 and not left
            fill = p['fill']
            assert fill['quantity'] == q and fill['lastTradeAt'] == e['receivedAt']
            near(fill['price'], value / q)
            fee = value * D('0.0006')
            near(fill['fee'], fee)
            cash[product] += value - fee
            fees[product] += fee
            qty[product] = D(0)
        elif kind == 'RENEW':
            rotations += 1
            assert stats['publications'] == 288 and p['root'] == prior
            assert p['seq'] == seq - 1 and p['bookHash'] == s['bookHash']
            archive = Path(str(path) + '.segment-1.json').read_bytes()
            assert sha256(archive).hexdigest() == p['archiveHash']
        elif kind == 'FINISH':
            assert seq == confirmed
            finish = dict(seq=seq, head=root, bookHash=s['bookHash'], ackAt=last)
            near(p['accounts']['cash'], sum(cash.values()))
            near(p['accounts']['fees'], sum(fees.values()))
        if kind in ('PUBLISH', 'BOOK'):
            for product in PRODUCTS:
                pocket = p['book']['pockets'][product]
                near(pocket['portfolio']['cash'], cash[product])
                near(pocket['portfolio']['positionQuantity'], qty[product])
                near(pocket['fees'], fees[product])
                if kind == 'PUBLISH' and close % DAY == 0:
                    window = pocket['dailyRiskWindow']
                    assert window['utcDayStart'] == close
                    near(window['openingEquity'], cash[product])
                    assert pocket['pending'] is None
    assert not attempts and not sales and not due and not candidate and finish
    assert n == count and end_root == root and seal == ack
    assert rotations == segments - 1
    assert contacts == [
        (product, rev + shift, lag)
        for shift in (0, 213)
        for product, rev, lag in (('SOL-USD', 12, -179980), ('ETH-USD', 15, 65020),
                                  ('XRP-USD', 15, 65020))
    ]
    assert stats == end['summary'] == dict(
        publications=288 * segments, decisions=1152 * segments,
        rows=3100 + (segments - 1) * 2304, candles=1152 * segments,
        books=256, shared=88, sales=6, rejected=2,
    )
    return dict(rows=n, receipts=confirmed, root=root, cash=str(sum(cash.values())),
                fees=str(sum(fees.values())), segments=segments)


if __name__ == '__main__':
    if not __debug__ or len(sys.argv) != 2:
        raise SystemExit('Use python3 without -O and one synthetic journal')
    source = Path(sys.argv[1]).resolve(strict=True)
    with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)) as connection:
        connection.execute('BEGIN')
        print(json.dumps(verify(connection, source)))
