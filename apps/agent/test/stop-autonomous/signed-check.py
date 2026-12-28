"""Read-only P2.1z8 V4 first-contact fixture cross-check, not an admission gate.

No keys, signatures, independent native strategy or live alarms are available
here. Check recorded bindings and closure, not the authority of the dossier.
Exit 0: reconciled, 1: invalid journal, 2: confirmed FINISH followed by veto.
"""
from contextlib import closing
from decimal import Decimal as D, getcontext
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3
import sys


GENESIS = '0c19ace99da880c3d804b5f85990519da37c14d28fd3c6b45cce904bd23aabc3'
POLICY = '6780008e4d8d4424a6a1e0fe5f65b3bdeec9948e14e930d7e6a80105756b7eac'
STRATEGY = '449a481c0fe62ba46cdb3a812bc3ba237ea0af72ebefb5746ea1b48e28850b97'
REMOTE = '0391755a0a6477292159a5ed1abbc081ade373d0a45a2522e2d44f57a74b9ecc'
RUN = 'PAPER-C-20270131-v1'
PRODUCTS = ('BTC-USD', 'ETH-USD', 'SOL-USD', 'XRP-USD')
START, END, PERIOD = 1801353600000, 1801440000000, 300000
EMPTY = '0' * 64
getcontext().prec = 50


def check(ok):
    if not ok:
        raise ValueError('INVALID_JOURNAL')


def near(actual, expected):
    check(type(actual) in (D, int) and abs(actual - expected) <= D('1e-9'))


def sha(text):
    return sha256(text.encode()).hexdigest()


def encode(value):
    # Compact JSON in the original property order. Preserve the journal's
    # decimal spelling, including JS's exponent threshold, without binary floats.
    if isinstance(value, dict):
        return '{' + ','.join(encode(k) + ':' + encode(v) for k, v in value.items()) + '}'
    if isinstance(value, list):
        return '[' + ','.join(map(encode, value)) + ']'
    if isinstance(value, D):
        check(value.is_finite() and -324 <= value.adjusted() <= 308)
        n = value.normalize()
        return format(n, 'f') if -6 <= n.adjusted() < 21 else str(n).lower()
    if type(value) is int:
        return str(value)
    if isinstance(value, str):
        return json.encoder.encode_basestring(value)
    return json.dumps(value, allow_nan=False)


def decode(text):
    value = json.loads(text, parse_float=D)
    check(encode(value) == text)  # includes duplicate keys and noncanonical numbers
    return value


def digest(value):
    return sha(encode(value))


def arm(e, p):
    m, evidence, now = e['manifest'], e['evidence'], e['now']
    check(set(e) == {'type', 'manifest', 'evidence', 'now', 'authenticated'})
    check(e['type'] == 'ARM' and e['authenticated'] is True and now < START)
    check(m['owner'] == 'owner' and m['mode'] == 'DAY' and m['enabled'] is True)
    check(m['run'] == RUN and m['startAt'] == START and digest(m['policy']) == POLICY)
    check(m['hash'] == digest({k: v for k, v in m.items() if k != 'hash'}))
    check(m['leaseUntil'] == END + PERIOD and m['watchUntil'] == now + PERIOD)
    check(m['codeHash'] == sha('code') and m['image'] == 'sha256:' + sha('image'))
    check(evidence['candidate'] == encode(m) and evidence['remoteHash'] == REMOTE)
    check(evidence['remote'] == evidence['pilot'] == 'MATCH')
    check(evidence['stopDay'] == 'RELEASED' and evidence['reservations'] == [])
    receipts = evidence['receipts']
    check([r['gate'] for r in receipts] == ['ARTIFACT', 'NUMERIC_PARITY', 'WATCH', 'STOP', 'BUDGET', 'APPROVAL'])
    check(len({r['issuer'] for r in receipts}) == len({r['digest'] for r in receipts}) == 6)
    for r in receipts:
        check(r['run'] == RUN and r['hash'] == m['hash'] and r['origin'] == 'PRIVATE_VERIFIED')
        check(r['verifiedAt'] <= now < m['leaseUntil'] <= r['expiresAt'])
        check(re.fullmatch('[a-f0-9]{64}', r['digest']))
    check(set(p) == {'challenge', 'allocation', 'configHash'} and p['configHash'] == sha('config'))
    check(re.fullmatch('[a-f0-9]{64}', p['challenge']) and p['challenge'] != EMPTY)
    allocation = dict(profile='CLOUDFLARE_SHARED_V1', exclusive=False, fallback=False,
                      otherUnitsPerMinute='UNKNOWN', guaranteed=False, on429='HALT',
                      unitsPerMinute=192, capacityPerMinute=1200, transportHash=sha('direct'),
                      verified=True, costsKnown=True, validFrom=now,
                      validUntil=m['leaseUntil'], leaseUntil=m['leaseUntil'])
    check(p['allocation'] == allocation)
    return m, p['allocation']


def ledger(db, kind, item):
    width = {'attempts': 4, 'sales': 3}.get(kind, 1)
    saved = db.execute('select seq,body from aj_unique where kind=? and key=?',
                       (kind, encode(item[:width]))).fetchall()
    check(saved == [(item[width + (kind == 'attempts')], encode(item))])


def journal(db, count):
    root = seal = GENESIS
    chunks = 0
    for n, (seq, parts, tip) in enumerate(db.execute('select * from aj_log order by seq'), 1):
        check(n == seq and 1 <= parts <= 64)
        rows = db.execute('select part,body from aj_chunk where seq=? order by part limit 65', (seq,)).fetchall()
        check(len(rows) == parts)
        for i, (part, text) in enumerate(rows):
            check(part == i and text.isascii() and 0 < len(text) <= 65536)
            check(i == parts - 1 or len(text) == 65536)
        chunks += parts
        raw = ''.join(v for _, v in rows)
        row = decode(raw)
        check(list(row) == ['seq', 'root', 'event', 'state', 'payload'])
        check(row['seq'] == seq and row['root'] == tip)
        e, s, p = row['event'], row['state'], row['payload']
        root = digest([root, seq, e, s, p])
        check(tip == root and type(e['now']) is int and s['lastAt'] == e['now'])
        if seq < count:
            seal = digest([seal, seq, root, e['now']])
            receipt = db.execute('select * from aj_ack where seq=?', (seq,)).fetchall()
            check(receipt == [(seq, root, e['now'], seal)])
        yield seq, root, seal, e, s, p
    check(chunks == db.execute('select count(*) from aj_chunk').fetchone()[0])


def weight(a):
    return 2 if a['family'] == 'L2' else (24 if a['revision'] == 1 else 21)


def reserve(db, seq, root, budget, allocation, history, group):
    units = sum(map(weight, group))
    body, stamp = db.execute('select body,stamp from aj_budget where seq=?', (seq,)).fetchone()
    check(decode(body) == dict(group=group, allocation=allocation, units=units))
    check(stamp == digest([budget, seq, root, body]))
    history.extend(group)
    check(sum(map(weight, history)) <= 192)
    check(sum(a['family'] == 'L2' for a in history) <= 48)
    check(sum(a['family'] == 'CANDLE' for a in history) <= 4)
    for a in group:
        ledger(db, 'attempts', [RUN, a['family'], a['productId'], a['slotAt'], a['generation'], seq])
    return stamp, units


def decimal(text):
    check(re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.[0-9]+)?', text))
    return D(text)


def grid(raw, windows, revision, close):
    series, fingerprint = [], []
    for product in PRODUCTS:
        rows = raw[product]
        check(len(rows) == (201 if revision == 1 else 2))
        candles = []
        for i, r in enumerate(rows):
            t = close - (len(rows) - i) * PERIOD
            check(set(r) == set('tTsiohlcvn') and r['s'] == product[:-4] and r['i'] == '5m')
            check(r['t'] == t and r['T'] == t + PERIOD - 1 and r['n'] == 1)
            o, h, low, c, v = (decimal(r[key]) for key in 'ohlcv')
            check(0 < low <= min(o, c) <= max(o, c) <= h and v >= 0)
            candles.append(dict(start=t, open=o, high=h, low=low, close=c, volume=v))
        if revision > 1:
            check(candles[0] == windows[product][-1])
        windows[product] = (windows[product] + candles[1:])[-200:]
        series.append(dict(productId=product, candles=candles))
        fingerprint.append([product, [list(c.values()) for c in candles]])
    return digest(dict(close=close, series=series, fingerprint=encode(fingerprint)))


class Accounts:
    """The signed V4 fixture buys passively and crosses the very first L2 stop."""

    def __init__(self):
        self.cash = dict.fromkeys(PRODUCTS, D(10000))
        self.fees = dict.fromkeys(PRODUCTS, D(0))
        self.positions = dict.fromkeys(PRODUCTS)
        self.pending = {}
        self.entries = self.intents = self.max_open = 0

    def publish(self, step, event, close):
        check([r['productId'] for r in step['decisions']] == list(PRODUCTS))
        check(not any(self.positions.values()) and event['merged'] is False)
        for row in step['decisions']:
            product = row['productId']
            check(row['closeAt'] == close and row['admission'] in ('APPROVED', 'REJECTED', 'NO_ACTION'))
            prior = self.pending.pop(product, None)
            check(len(row['settlements']) == int(prior is not None))
            for f in row['settlements']:
                check(f['parentClose'] == close - PERIOD and f['clientOrderId'] == prior['clientOrderId'])
                if f['outcome'] != 'FILLED':
                    check(f['outcome'] in ('EXPIRED', 'CANCELLED') and f['fee'] is None)
                    continue
                q, price = f['quantity'], f['price']
                check(q == prior['quantity'] > 0 and 0 < price <= prior['limitPrice'])
                check(close - PERIOD <= f['executedAt'] <= close + 1 and f['protection']['side'] == 'LONG')
                fee = q * price * D('0.0001')
                near(f['fee'], fee)
                self.cash[product] -= q * price + fee
                self.fees[product] += fee
                self.entries += 1
                position = event['positions'][product]
                check(position['enteredAt'] == f['executedAt'] and position['quantity'] == q)
                check(position['side'] == 'LONG' and position['stop'] > 0)
                self.positions[product] = dict(position, publishedAt=event['now'], lastBookAt=None,
                                               nextAt=(event['now'] + 5999) // 5000 * 5000)
            check(bool(event['positions'][product]) == bool(self.positions[product]))
            if row['dueAt'] is not None:
                order = row['order']
                check(row['admission'] == 'APPROVED' and order['side'] == 'BUY' and order['type'] == 'LIMIT')
                check(row['dueAt'] == close + PERIOD and order['limitPrice'] > 0 and order['quantity'] > 0)
                self.pending[product] = order
                self.intents += 1
            b = step['book']
            pocket = b['pockets'][product]
            for k in ('cash', 'averagePrice', 'positionQuantity'):
                near(row[k], pocket['portfolio'][k])
            check(row['protection'] == pocket['protection'] and row['lastTradeAt'] == pocket['lastTradeAt'])
            near(row['equity'], b['equity'][product])
            near(row['realizedPnl'], pocket['realizedPnl'])
            near(row['dailyPnl'], pocket['lastDailyPnl'])
            near(b['exposure'][product], row['reservation'] + row['positionQuantity'] * pocket['previousMark']['price'])
        self.max_open = max(self.max_open, sum(map(bool, self.positions.values())))

    def sale(self, db, seq, e, p):
        product, slot = e['productId'], e['slotAt']
        pos, raw, fill = self.positions[product], p['raw'], p['fill']
        check(slot == pos['nextAt'] < END and slot % 5000 == 0)
        check(raw['coin'] == product[:-4] and raw['time'] == e['bookAt'])
        check(pos['publishedAt'] <= e['bookAt'] <= e['receivedAt'] <= slot + 2000)
        check(e['receivedAt'] - e['bookAt'] <= 2000 and e['receivedAt'] >= e['sentAt'])
        bids, asks = raw['levels']
        for side, direction in ((bids, -1), (asks, 1)):
            check(1 <= len(side) <= 20)
            for i, level in enumerate(side):
                check(set(level) == {'px', 'sz', 'n'} and type(level['n']) is int and level['n'] > 0)
                check(decimal(level['px']) > 0 and decimal(level['sz']) > 0)
                if i:
                    check(direction * (decimal(level['px']) - decimal(side[i-1]['px'])) > 0)
        check(decimal(bids[0]['px']) == e['bid'] <= pos['stop'] and e['bid'] < decimal(asks[0]['px']))
        q = left = pos['quantity']
        check(decimal(bids[0]['sz']) < q and fill['quantity'] == q)
        value = D(0)
        for bid in bids:
            size = min(left, decimal(bid['sz']))
            value += size * decimal(bid['px'])
            left -= size
        check(not left and fill['productId'] == product and fill['side'] == 'SELL')
        check(fill['lastTradeAt'] == e['receivedAt'] and digest(fill) == e['fillHash'])
        ledger(db, 'sales', [RUN, product, pos['enteredAt'], seq, e['fillHash']])
        fee = value * D('0.0006')
        self.cash[product] += value - fee
        self.fees[product] += fee
        near(fill['price'], value / q)
        near(fill['fee'], fee)
        near(fill['fees'], self.fees[product])
        for key in ('cash', 'equity'):
            near(fill[key], self.cash[product])
        near(fill['realizedPnl'], self.cash[product] - 10000)
        near(fill['lastDailyPnl'], self.cash[product] - 10000)
        self.positions[product] = None

    def book(self, b, windows, rev):
        close = START + PERIOD * rev
        check(b['arm'] == 'C' and b['configHash'] == STRATEGY and b['revision'] == rev)
        check(b['closeAt'] == close and b['candles'] == windows)
        for product in PRODUCTS:
            pocket, pos = b['pockets'][product], self.positions[product]
            portfolio = pocket['portfolio']
            check(pocket['productId'] == product and pocket['revision'] == rev and pocket['closeAt'] == close)
            check((pocket['pending'] is not None) == (product in self.pending))
            q = pos['quantity'] if pos else 0
            cash = self.cash[product]
            mark = windows[product][-1]['close']
            check(pocket['previousMark']['price'] == mark and pocket['previousMark']['candleClosedAt'] == close)
            check(portfolio['positionQuantity'] == q and cash >= 0)
            near(portfolio['cash'], cash)
            near(pocket['fees'], self.fees[product])
            near(pocket['realizedPnl'], cash + q * portfolio['averagePrice'] - 10000)
            near(b['equity'][product], cash + q * mark)
            window = pocket['dailyRiskWindow']
            check(window['utcDayStart'] == (END if rev == 288 else START))
            near(window['openingEquity'], cash if rev == 288 else D(10000))
            near(pocket['lastDailyPnl'], cash + q * mark - window['openingEquity'])
            if pos:
                protection = pocket['protection']
                check(protection['side'] == 'LONG' and protection['stopLossPrice'] == pos['stop'])
                check(protection['enteredAt'] == pocket['enteredAt'] == pos['enteredAt'])
                check(protection['averagePrice'] == portfolio['averagePrice'] > 0)
            else:
                check(pocket['protection'] is None and pocket['enteredAt'] is None and portfolio['averagePrice'] == 0)

    def finish(self, a, sales):
        check(not any(self.positions.values()) and not self.pending and not a['pending'] and not a['open'])
        check(a['entries'] == self.entries == sales == a['stops'] > 0 and a['ordinaryExits'] == 0)
        check(a['intents'] == self.intents and a['maxOpen'] == self.max_open)
        near(a['initial'], 40000)
        near(a['cash'], sum(self.cash.values()))
        near(a['equity'], sum(self.cash.values()))
        near(a['markedNet'], sum(self.cash.values()) - 40000)
        near(a['fees'], sum(self.fees.values()))


def audit(db):
    db.execute('pragma query_only=on')
    db.execute('pragma trusted_schema=off')
    db.execute('begin')
    check(db.execute('pragma integrity_check').fetchall() == [('ok',)])
    check(not db.execute('pragma foreign_key_check').fetchall())
    schema = {'aj_head', 'aj_log', 'aj_ack', 'aj_budget', 'aj_unique', 'aj_chunk', 'release_slice', 'release_veto'}
    check(set(db.execute("select name from sqlite_master where type='table'")) == {(k,) for k in schema})
    veto = db.execute('select singleton,code,at from release_veto').fetchall()
    (singleton, body, stamp), = db.execute('select * from aj_head')
    check(singleton == 1 and stamp == digest(body))
    tip = decode(body)
    terminal = tip['head']['state']
    if veto:
        check(terminal['status'] == 'halted' and terminal['code'] == 'UNCERTAIN')
        check(veto == [(1, 'UNCERTAIN', terminal['lastAt'])])
    else:
        check(terminal['status'] == 'ended' and terminal['code'] == 'COMPLETE')
    count = db.execute('select count(*) from aj_log').fetchone()[0]
    check(count == tip['head']['seq'] == tip['ackSeq'] + 1 and count >= 288 * 8 + 3)
    check(db.execute('select count(*) from aj_ack').fetchone()[0] == count - 1)
    budget = GENESIS
    book_hash = EMPTY
    phase = 'waiting'
    rev = last = renewals = debits = units = 0
    expected_slice = 1
    prior_root = GENESIS
    final_claim = None
    owner, generation = 'owner', 1
    owners = {owner}
    stats = dict(candles=0, rows=0, books=0, shared=0, sales=0, decisions=0, publications=0, rejected=0)
    accounts = Accounts()
    windows = {key: [] for key in PRODUCTS}
    raw, prior = {}, {}
    history, flight = [], []
    candidate = token = computing = delivered = published = finish = None
    for seq, root, seal, e, s, p in journal(db, count):
        kind, now = e['type'], e['now']
        check(now >= last)
        previous, last = last, now
        close = START + PERIOD * (rev + 1)
        history = [a for a in history if a.get('sentAt', a['slotAt'] + 500) > now - 60000]
        if seq == 1:
            manifest, allocation = arm(e, p)
            watch, lease = manifest['watchUntil'], manifest['leaseUntil']
            handoff = now
            ledger(db, 'owners', [owner, seq])
            ledger(db, 'challenges', [p['challenge'], seq])
            code = 'ARMED'
        else:
            check(now < min(watch, lease))
            if kind not in ('WATCH', 'RECOVER', 'HALT'):
                check(e['owner'] == owner)
            if phase in ('collecting', 'computing', 'ready'):
                check(now < close + 110000)
            if phase == 'verifying':
                check(kind in ('RECONCILED', 'HALT'))
        if kind == 'ARM':
            check(seq == 1)
        elif kind == 'WATCH':
            check(p is None and type(e['watchUntil']) is int and watch < e['watchUntil'] <= now + PERIOD)
            watch = e['watchUntil']
            renewals += 1
            code = 'WATCH'
        elif kind == 'RECOVER':
            check(p is None and e['verified'] is True and not flight and phase in ('waiting', 'watching'))
            check(now < prior_state['dueAt'] and e['owner'] not in owners and e['owner'])
            owner = e['owner']
            owners.add(owner)
            ledger(db, 'owners', [owner, seq])
            generation += 1
            code = 'RECOVERED'
        elif kind in ('RESERVE', 'RESERVE_L2'):
            check(renewals and not flight and not raw and p is None and phase in ('waiting', 'watching'))
            candles = kind == 'RESERVE'
            if candles:
                check(not any(accounts.positions.values()) and e['revision'] == rev + 1 <= 288)
                family, slot, products = 'CANDLE', close + 60000, PRODUCTS
                stats['candles'] += 4
                stats['rows'] += 8 if rev else 804
                phase, code = 'collecting', 'RESERVED'
            else:
                family, slot = 'L2', e['slotAt']
                check(slot == prior_state['nextAt'] and slot < END)
                products = [k for k, v in accounts.positions.items() if v and v['nextAt'] == slot]
                check(products)
                stats['books'] += len(products)
                if slot % 15000 == 0:
                    stats['shared'] += len(products)
                code = 'RESERVED_L2'
            check(slot <= now <= slot + 500 and slot == prior_state['dueAt'])
            # In this virtual-clock run, idle alarms advance by at most 60 s,
            # with a 1 s lead for the last wake. WATCH rebases, never renumbers.
            check(handoff < slot - 1000)
            expected_slice += (slot - 1000 - handoff + 59999) // 60000
            if candles and rev == 287:
                # Claim is fenced to the last confirmed head *before* RESERVE,
                # not to FINISH or HALT. UTC is frozen during the offline replay;
                # this deadline cannot certify how much wall time elapsed.
                wake = slot - 1000
                check(previous <= wake and now == slot)
                final_claim = (1, expected_slice, 'RUNNING', min(wake + 120000, watch, lease),
                               owner, prior_root)
            flight = [dict(family=family, productId=k, slotAt=slot, generation=generation,
                           revision=rev + int(candles), parentHash=book_hash, reservedAt=now) for k in products]
            budget, cost = reserve(db, seq, root, budget, allocation, history, flight)
            debits += 1
            units += cost
        elif kind in ('RESULT', 'BOOK'):
            product, sent, received = e['productId'], e['sentAt'], e['receivedAt']
            a, = [a for a in flight if a['productId'] == product]
            flight.remove(a)
            slot = a['slotAt']
            check(type(sent) is type(received) is int and a['reservedAt'] <= sent <= slot + 500)
            check(sent <= received <= now and e['revision'] == a['revision'])
            history[history.index(a)] = dict(a, sentAt=sent)
            if kind == 'RESULT':
                check(a['family'] == 'CANDLE' and e['ok'] is True and received <= sent + 30000)
                check(set(p) == {'raw'} and product not in raw and close <= sent)
                raw[product] = p['raw']
                if rev:
                    check(raw[product][0] == prior[product])
                prior[product] = raw[product][-1]
                code = 'RESULT'
            else:
                check(a['family'] == 'L2' and all(e[k] == v for k, v in a.items()))
                accounts.sale(db, seq, e, p)
                check(digest(p['book']) == e['bookHash'])
                book_hash = e['bookHash']
                accounts.book(p['book'], windows, rev)
                generation += 1
                stats['sales'] += 1
                code = 'SOLD'
        elif kind == 'GRID_VERIFIED':
            check(phase == 'collecting' and not flight and p is None and e['revision'] == rev + 1)
            grid_hash = grid(raw, windows, rev + 1, close)
            raw = {}
            check(grid_hash == e['hash'])
            token = dict(run=RUN, owner=owner, revision=rev + 1, closeAt=close,
                         generation=generation, parentHash=book_hash, gridHash=grid_hash)
            computing, phase, code = now, 'computing', 'COMPUTING'
        elif kind == 'CANDIDATE':
            check(phase == 'computing' and e['token'] == token and set(p) == {'step'})
            candidate = p['step']
            check(digest(candidate) == e['hash'])
            delivered = e['deliveredAt']
            check(type(delivered) is int and computing <= delivered <= now)
            phase, code = 'ready', 'READY'
        elif kind == 'PUBLISH':
            check(phase == 'ready' and e['token'] == token and set(p) == {'book'})
            check(previous <= e['decidedAt'] <= now and candidate['book'] == p['book'])
            check(close + 60000 <= now < close + 110000 and digest(p['book']) == e['hash'])
            rev += 1
            accounts.publish(candidate, e, close)
            accounts.book(p['book'], windows, rev)
            stats['publications'] += 1
            stats['decisions'] += 4
            generation += 1
            published, book_hash = now, e['hash']
            candidate = token = computing = delivered = None
            phase, code = 'watching', 'PUBLISHED'
        elif kind == 'FINISH':
            check(seq == count - 1 and phase == 'watching' and rev == 288 and not flight)
            check(e == dict(type='FINISH', owner=owner, now=now) and set(p) == {'accounts'})
            accounts.finish(p['accounts'], stats['sales'])
            finish = dict(seq=seq, head=root, bookHash=book_hash, ackAt=now)
            phase, code = 'verifying', 'VERIFYING'
        elif kind == 'HALT':
            check(seq == count and phase == 'verifying' and now == finish['ackAt'])
            check(e == dict(type='HALT', code='UNCERTAIN', now=now) and p is None)
            check(veto == [(1, 'UNCERTAIN', now)])
            owner, phase, code = None, 'halted', 'UNCERTAIN'
        elif kind == 'RECONCILED':
            check(not veto)
            check(seq == count and phase == 'verifying' and e['verified'] is True and e['hash'] == book_hash)
            check(p['closed'] is True and p == dict(early=finish, cold=finish, ackRoot=seal, closed=True))
            owner, phase, code = None, 'ended', 'COMPLETE'
        else:
            raise ValueError('INVALID_JOURNAL')

        busy = {a['productId'] for a in flight if a['family'] == 'L2'}
        nxt = min((pos['nextAt'] for k, pos in accounts.positions.items()
                   if pos and k not in busy and pos['nextAt'] < END), default=None)
        deadlines = [watch, lease]
        if nxt is not None:
            deadlines.append(nxt)
        if phase in ('waiting', 'watching') and rev < 288:
            deadlines.append(close + PERIOD * (kind == 'PUBLISH') + 60000)
        if phase in ('collecting', 'computing', 'ready'):
            deadlines.append(close + 110000)
        deadlines.extend(a['slotAt'] + (30500 if a['family'] == 'CANDLE' else 2000) for a in flight)
        expected = dict(status=phase, code=code, run=RUN, mode='DAY', simulated=False,
                        owner=owner, hash=manifest['hash'], bookHash=book_hash, generation=generation,
                        revision=rev, publishedAt=published, startAt=START, endAt=END,
                        closeAt=START + PERIOD * (rev + 1), dueAt=min(deadlines) if owner else None,
                        nextAt=nxt, leaseUntil=lease, watchUntil=watch, lastAt=now, token=token,
                        candidateHash=digest(candidate) if candidate else None, computingAt=computing,
                        deliveredAt=delivered, positions=accounts.positions, inFlight=flight,
                        summary=stats, late=None, segment=1, dailyBooks=stats['books'], bookDay=START // 86400000)
        check(s == expected and s['simulated'] is False)
        if kind in ('PUBLISH', 'BOOK') and not flight:
            handoff = now
        prior_state, prior_root = s, root

    check(finish and final_claim and stats['candles'] == 1152 and stats['rows'] == 3100)
    check(stats['books'] == stats['sales'] <= 69120 and stats['decisions'] == 1152)
    check(tip == dict(head=dict(seq=count, root=root, owner='', state=s), ackSeq=count - 1,
                      ackRoot=seal, time=finish['ackAt'], history=history, budgetRoot=budget))
    check(db.execute('select count(*) from aj_budget').fetchone()[0] == debits)
    unique = 1 + len(owners) + stats['candles'] + stats['books'] + stats['sales']
    check(db.execute('select count(*) from aj_unique').fetchone()[0] == unique)
    claim, = db.execute('select singleton,id,phase,at,owner,root from release_slice')
    if phase == 'halted':
        check(claim == final_claim and last < claim[3])
        verdict = 'HALTED_UNRECONCILED'
    else:
        check(phase == 'ended' and not veto)
        check(claim == (1, expected_slice, 'COMPLETE', claim[3], '', root))
        check(last <= claim[3] < final_claim[3])
        verdict = 'MATCH'
    return dict(verdict=verdict, events=count, receipts=count - 1, owners=len(owners),
                slices=expected_slice, renewals=renewals,
                debits=debits, units=units, entries=accounts.entries, **stats)


def main():
    result = dict(environment='OFFLINE', authorization='NOT_AUTHORIZED')
    try:
        check(len(sys.argv) == 2)
        path = Path(sys.argv[1]).resolve(strict=True)
        check(path.is_file())
        # Only a closed, self-contained file. Immutable mode cannot create WAL
        # sidecars and must not silently omit a writer's uncheckpointed rows.
        check(not any(Path(str(path) + suffix).exists() for suffix in ('-wal', '-journal', '-shm')))
        before = path.stat()
        with closing(sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)) as db:
            counts = audit(db)
        after = path.stat()
        check(before.st_ino == after.st_ino and before.st_dev == after.st_dev and before.st_size == after.st_size)
        check(before.st_mtime_ns == after.st_mtime_ns and before.st_ctime_ns == after.st_ctime_ns)
        result.update(counts)
    except Exception:
        result.update(verdict='INVALID_JOURNAL')
    print(json.dumps(result, separators=(',', ':')))
    return {'MATCH': 0, 'INVALID_JOURNAL': 1, 'HALTED_UNRECONCILED': 2}[result['verdict']]


if __name__ == '__main__':
    sys.exit(main())
