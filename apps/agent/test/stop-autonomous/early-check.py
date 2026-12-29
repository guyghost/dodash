"""Offline P2.1z10 synthetic qualification only: early-check.py A.sqlite B.sqlite.

Two files for a standalone journal, four for workerd (owner A/B, control A/B).
Compare logical rows, not SQLite page placement. Check the virtual clock and
accounts, plus the two STOP records and cleared alarms when present. Cannot
establish export provenance, physical image, native indicators, cloud authority
or admission. Only a technical verdict may leave the verifier.
"""
from contextlib import ExitStack, closing
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import re
import sqlite3
import sys


RUN = 'SIM-EARLY-20261230-v1'
START, END, PERIOD = 1798588800000, 1798675200000, 300000
LEASE = END + 900000
ORIGIN = '3ed64bd2caf46c09c5f76c3768d7300fe6ca960756bdc908795ac0163454992f'
# Concatenated JSON.stringify(autonomousCandles(START, i)), i = 1..288.
CANDLES = '21dada259ad231c7944062d4615d0b44d50e44d2983157e095666a25776efc81'


def primitives():
    # The first-contact calculations depend on three module constants. Give
    # them a private namespace; never change an imported verifier or invoke
    # its signed admission, audit, CLI, or signed terminal/veto policy.
    spec = spec_from_file_location('_early_math', Path(__file__).with_name('signed-check.py'))
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    module.RUN, module.START, module.END = RUN, START, END
    return module


math = primitives()
check, digest, PRODUCTS = math.check, math.digest, math.PRODUCTS
TABLES = {
    'aj_log': ('seq parts root', 1), 'aj_chunk': ('seq part body', 2),
    'aj_ack': ('seq root time seal', 1), 'aj_budget': ('seq body stamp', 1),
    'aj_unique': ('kind key seq body', 2), 'aj_head': ('id body stamp', 1),
    'release_slice': ('singleton id phase at owner root', 1),
    'release_veto': ('singleton code at', 1), 'early_wake': ('id at', 1),
}


def snapshot(path):
    check(path.is_file() and not any(Path(str(path) + s).exists()
                                     for s in ('-wal', '-journal', '-shm')))
    st = path.stat()
    # The fixed one-day fixture is ~60 MiB. Bound even SQLite's own schema
    # and integrity-check work before opening an untrusted export.
    check(0 < st.st_size <= 256 * 1024 * 1024)
    return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns


ALARM = {'_cf_METADATA': ('key value', 1)}
OWNER = TABLES | ALARM | {
    'early_owner': ('id version image probe started stamp phase due pulse steps finished '
                    'opening controller closing', 1),
}
CONTROL = ALARM | {
    'early_control': ('id phase started stamp due version probe opening owner pulse closing finished', 1),
}
INTEGER_FIELDS = {'id', 'probe', 'started', 'stamp', 'due', 'steps', 'finished'}
UUID4 = r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
IMAGE_BINDING = 'sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f'
UUID = r'[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'


def inspect(db, tables):
    # Bound SQL values before Python materializes them, including on malformed
    # inputs. The writer uses 64 KiB chunks and no larger single-column value.
    db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 131072)
    db.execute('pragma query_only=on')
    db.execute('pragma trusted_schema=off')
    db.execute('pragma cache_size=-4096')
    db.execute('pragma temp_store=file')
    db.execute('begin')
    check(db.execute('pragma integrity_check(1)').fetchmany(2) == [('ok',)])
    check(db.execute('pragma foreign_key_check').fetchone() is None)
    found = set()
    for name, kind, sql in db.execute('select name,type,sql from sqlite_schema'):
        if name.startswith('sqlite_'):
            continue
        check(name in tables and kind == 'table' and sql.upper().startswith('CREATE TABLE '))
        names, width = tables[name]
        fields = names.split()
        columns = db.execute(f'pragma table_xinfo({name})').fetchmany(len(fields) + 1)
        check([c[1] for c in columns] == fields and not any(c[6] for c in columns))
        check([c[5] for c in columns] == [i + 1 if i < width else 0 for i in range(len(fields))])
        if name in ('early_owner', 'early_control'):
            check(all(c[2] == ('INTEGER' if c[1] in INTEGER_FIELDS else 'TEXT') for c in columns))
        found.add(name)
    check(found == tables.keys())
    if '_cf_METADATA' in found:
        check(db.execute('select key,value from _cf_METADATA where key=1').fetchmany(2) == [(1, None)])
    if 'early_control' in found:
        return
    for table in ('early_wake', 'release_veto'):
        check(db.execute(f'select 1 from {table}').fetchone() is None)
    check(2308 <= db.execute('select count(*) from aj_log').fetchone()[0] <= 4096)


def terminal(db, name, schema):
    cursor = db.execute(f'select * from {name}')
    fields = schema[name][0].split()
    check([c[0] for c in cursor.description] == fields)
    row, = cursor.fetchmany(2)
    record = dict(zip(fields, row, strict=True))
    check(all(type(v) is (int if k in INTEGER_FIELDS else str) for k, v in record.items()))
    check(record['id'] == 1 and record['phase'] == 'STOPPED' and record['due'] == 0)
    probe, start, stamp, finish = (record[k] for k in ('probe', 'started', 'stamp', 'finished'))
    last = 1798927200000  # 2027-01-02T22:00:00Z
    check(1798495200000 <= probe <= last - 1800000 and probe % 60000 == 0)
    check(probe <= start < probe + 60000)
    check(start <= stamp <= finish < min(stamp + 60000, start + 1800000, last))
    return record


def stopped(owner, control):
    # Only receipts link the two clocks. Never order one machine's timestamps
    # against the other's. Export provenance and actual image remain external.
    o = terminal(owner, 'early_owner', OWNER)
    c = terminal(control, 'early_control', CONTROL)
    check(o['steps'] == 288 and o['image'] == IMAGE_BINDING)
    check(o['version'] == c['owner'] and c['version'] == o['controller'])
    check(all(o[k] == c[k] for k in ('probe', 'opening', 'pulse', 'closing')))
    versions = (o['version'], c['version'])
    tickets = (o['opening'], o['pulse'], o['closing'])
    check(len(set(versions + tickets)) == 5)
    check(all(re.fullmatch(UUID, v) for v in versions))
    check(all(re.fullmatch(UUID4, v) for v in tickets))


def compare(left, right, tables):
    for name, (names, width) in tables.items():
        order = ','.join(names.split()[:width])
        query = f'select * from {name} order by {order}'
        for a, b in zip(left.execute(query), right.execute(query), strict=True):
            check(a == b and all(type(x) is type(y) for x, y in zip(a, b)))


# Every expected event has a closed projection, including the distinction
# between a candle receipt and a sale against a prior reserved generation.
EVENT_FIELDS = {
    'SIMULATE': 'mode owner run hash startAt watchUntil leaseUntil',
    'WATCH': 'watchUntil', 'RECOVER': 'owner verified',
    'RESERVE': 'owner revision', 'RESERVE_L2': 'owner slotAt',
    'RESULT': 'owner revision productId sentAt receivedAt ok',
    'BOOK': ('owner family productId slotAt generation revision parentHash reservedAt '
             'sentAt receivedAt bookAt bid fillHash bookHash'),
    'GRID_VERIFIED': 'owner revision hash', 'CANDIDATE': 'owner token hash deliveredAt',
    'PUBLISH': 'owner token hash positions decidedAt merged',
    'FINISH': 'owner', 'RECONCILED': 'owner verified hash',
}


def same(a, b):
    # Python otherwise treats false as zero and true as one in JSON objects.
    if type(a) is not type(b):
        return False
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(same(v, b[k]) for k, v in a.items())
    if isinstance(a, list):
        return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
    return a == b


class Replay:
    def __init__(self, db):
        self.db = db
        self.count = db.execute('select count(*) from aj_log').fetchone()[0]
        self.rows = math.journal(db, self.count)
        self.accounts = math.Accounts()
        self.windows = {k: [] for k in PRODUCTS}
        self.source = sha256()
        self.stats = dict(candles=0, rows=0, books=0, shared=0, sales=0,
                          decisions=0, publications=0, rejected=0)
        self.owner, self.generation = 'sim-owner', 1
        self.budget, self.book_hash = math.GENESIS, math.EMPTY
        self.flight, self.history = [], []
        self.token = self.candidate = self.published = None
        self.rev = self.debits = self.units = 0
        self.slice = 1
        self.now = START - 10000
        self.watch = self.now + PERIOD
        self.phase = 'waiting'

    def read(self, kind):
        self.seq, self.root, self.seal, event, self.state, payload = next(self.rows)
        check(event['type'] == kind and event['now'] == self.now < min(self.watch, LEASE))
        check(set(event) == {'type', 'now', *EVENT_FIELDS[kind].split()})
        if kind not in ('WATCH', 'RECOVER'):
            check(event['owner'] == self.owner)
        self.history = [a for a in self.history if a.get('sentAt', a['slotAt'] + 500) > self.now - 60000]
        return event, payload

    def verify(self, code):
        busy = {a['productId'] for a in self.flight}
        nxt = min((pos['nextAt'] for k, pos in self.accounts.positions.items()
                   if pos and k not in busy and pos['nextAt'] < END), default=None)
        close = START + PERIOD * (self.rev + 1)
        deadlines = [self.watch, LEASE]
        if nxt is not None:
            deadlines.append(nxt)
        if self.phase in ('waiting', 'watching') and self.rev < 288:
            deadlines.append(close + 60000)
        if self.token or self.phase == 'collecting':
            deadlines.append(close + 110000)
        deadlines.extend(a['slotAt'] + (30500 if a['family'] == 'CANDLE' else 2000) for a in self.flight)
        expected = dict(status=self.phase, code=code, run=RUN, mode='EARLY', simulated=True,
                        owner=self.owner, hash=ORIGIN, bookHash=self.book_hash, generation=self.generation,
                        revision=self.rev, publishedAt=self.published, startAt=START, endAt=END,
                        closeAt=close, dueAt=min(deadlines) if self.owner else None,
                        nextAt=nxt, leaseUntil=LEASE, watchUntil=self.watch, lastAt=self.now, token=self.token,
                        candidateHash=self.candidate, computingAt=self.now if self.token else None,
                        deliveredAt=self.now if self.candidate else None, positions=self.accounts.positions,
                        inFlight=self.flight, summary=self.stats, late=None, segment=1,
                        dailyBooks=self.stats['books'], bookDay=START // 86400000)
        check(same(self.state, expected))

    def start(self):
        e, p = self.read('SIMULATE')
        check(e == dict(type='SIMULATE', mode='EARLY', owner='sim-owner', run=RUN, hash=ORIGIN,
                        startAt=START, watchUntil=self.watch, leaseUntil=LEASE, now=self.now))
        check(digest(p) == ORIGIN)
        self.allocation = p['allocation']
        math.ledger(self.db, 'owners', [self.owner, self.seq])
        self.verify('SIMULATED')

    def recover(self):
        # Exactly once at the calm C1 handoff, before the next virtual alarm.
        check(not self.flight and self.now < self.state['dueAt'])
        e, p = self.read('RECOVER')
        check(p is None and e['verified'] is True and set(e) == {'type', 'now', 'verified', 'owner'})
        self.owner = e['owner']
        check(re.fullmatch('[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}', self.owner))
        math.ledger(self.db, 'owners', [self.owner, self.seq])
        self.generation += 1
        self.verify('RECOVERED')

    def wake(self, slot):
        # Reconstruct each 60s idle alarm, the independent 3s pulse lead and
        # the 1s dispatch lead. A recovery replaces a fence, not its slice id.
        for _ in range(12):
            due = min(slot, self.watch)
            target = min(self.now + 60000, max(self.now + 1, due - 1000))
            check(self.now < target <= due)
            if self.watch - target <= 120000:
                self.now = max(self.now, target - 3000)
                e, p = self.read('WATCH')
                self.watch = min(self.now + PERIOD, LEASE)
                check(p is None and e == dict(type='WATCH', now=self.now, watchUntil=self.watch))
                self.verify('WATCH')
            self.slice += 1
            self.now = target
            if slot <= target + 1000:
                self.now = slot
                return
        raise ValueError('INVALID_TIME')

    def reserve(self, candles, products):
        family = 'CANDLE' if candles else 'L2'
        e, p = self.read('RESERVE' if candles else 'RESERVE_L2')
        revision = self.rev + int(candles)
        check(p is None and not self.flight)
        if candles:
            check(e['revision'] == revision and not any(self.accounts.positions.values()))
            self.stats['candles'] += 4
            self.stats['rows'] += 8 if self.rev else 804
            self.phase = 'collecting'
        else:
            check(e['slotAt'] == self.now < END)
            self.stats['books'] += len(products)
            if self.now % 15000 == 0:
                self.stats['shared'] += len(products)
        self.flight = [dict(family=family, productId=k, slotAt=self.now, generation=self.generation,
                            revision=revision, parentHash=self.book_hash, reservedAt=self.now) for k in products]
        self.budget, cost = math.reserve(self.db, self.seq, self.root, self.budget,
                                         self.allocation, self.history, self.flight)
        self.debits += 1
        self.units += cost
        self.verify('RESERVED' if candles else 'RESERVED_L2')

    def receive(self, kind):
        e, p = self.read(kind)
        a, = [a for a in self.flight if a['productId'] == e['productId']]
        self.flight.remove(a)
        check(e['sentAt'] == e['receivedAt'] == self.now and e['revision'] == a['revision'])
        self.history[self.history.index(a)] = dict(a, sentAt=self.now)
        return a, e, p

    def cycle(self, revision):
        close = START + PERIOD * revision
        self.wake(close + 60000)
        self.reserve(True, PRODUCTS)
        raw = {}
        while self.flight:
            a, e, p = self.receive('RESULT')
            check(e['ok'] is True and set(p) == {'raw'})
            raw[a['productId']] = p['raw']
            self.verify('RESULT')
        self.source.update(math.encode([raw[k] for k in PRODUCTS]).encode())
        grid_hash = math.grid(raw, self.windows, revision, close)
        e, p = self.read('GRID_VERIFIED')
        check(e['hash'] == grid_hash and e['revision'] == revision and p is None)
        self.token = dict(run=RUN, owner=self.owner, revision=revision, closeAt=close,
                          generation=self.generation, parentHash=self.book_hash, gridHash=grid_hash)
        self.phase = 'computing'
        self.verify('COMPUTING')
        e, p = self.read('CANDIDATE')
        check(e['token'] == self.token and e['deliveredAt'] == self.now and set(p) == {'step'})
        step = p['step']
        self.candidate = digest(step)
        check(e['hash'] == self.candidate)
        self.phase = 'ready'
        self.verify('READY')
        e, p = self.read('PUBLISH')
        check(e['token'] == self.token and e['decidedAt'] == self.now and set(p) == {'book'})
        check(step['book'] == p['book'] and digest(p['book']) == e['hash'])
        self.accounts.publish(step, e, close)
        self.accounts.book(p['book'], self.windows, revision)
        self.stats['publications'] += 1
        self.stats['decisions'] += 4
        self.rev = revision
        self.generation += 1
        self.published, self.book_hash = self.now, e['hash']
        self.candidate = self.token = None
        self.phase = 'watching'
        self.verify('PUBLISHED')

    def sales(self):
        products = [k for k in PRODUCTS if self.accounts.positions[k]]
        if not products:
            return
        self.wake(self.state['nextAt'])
        self.reserve(False, products)
        while self.flight:
            a, e, p = self.receive('BOOK')
            check(all(e[k] == v for k, v in a.items()) and e['bookAt'] == self.now)
            check(set(p) == {'raw', 'fill', 'book'} and digest(p['book']) == e['bookHash'])
            bids, asks = p['raw']['levels']
            check(len(bids) == 2 and len(asks) == 1)
            pos = self.accounts.positions[e['productId']]
            tick = 0.0001 if e['productId'] == 'XRP-USD' else 0.01
            best = int(float(pos['stop']) / tick) - 1
            for i, level in zip((0, -1, 1), bids + asks):
                check(level['px'] == f'{(best + i) * tick:.4f}' and level['n'] == 1)
                math.near(math.decimal(level['sz']), pos['quantity'] / math.D(1 if i else 2))
            self.accounts.sale(self.db, self.seq, e, p)
            self.accounts.book(p['book'], self.windows, self.rev)
            self.book_hash = e['bookHash']
            self.generation += 1
            self.stats['sales'] += 1
            self.verify('SOLD')

    def finish(self):
        check(self.source.hexdigest() == CANDLES and self.generation == 296)
        check(self.stats['sales'] == self.stats['books'] == 6 and self.stats['rows'] == 3100)
        check(self.stats['publications'] == 288 and self.stats['candles'] == self.stats['decisions'] == 1152)
        check(self.units == 4 * (24 + 287 * 21) + 6 * 2)
        e, p = self.read('FINISH')
        check(e == dict(type='FINISH', owner=self.owner, now=self.now) and set(p) == {'accounts'})
        self.accounts.finish(p['accounts'], 6)
        self.phase = 'verifying'
        self.verify('VERIFYING')
        proof = dict(seq=self.seq, head=self.root, bookHash=self.book_hash, ackAt=self.now)
        check(self.seq == self.count - 1)
        e, p = self.read('RECONCILED')
        check(e['verified'] is True and e['hash'] == self.book_hash)
        check(p['closed'] is True and p == dict(early=proof, cold=proof, ackRoot=self.seal, closed=True))
        self.owner, self.phase = None, 'ended'
        self.verify('COMPLETE')
        # Exhaust the iterator to check the total fragment count as well.
        check(next(self.rows, None) is None and self.seq == self.count)
        (singleton, body, stamp), = self.db.execute('select * from aj_head')
        check(singleton == 1 and len(body) <= 65536 and stamp == digest(body))
        tip = dict(head=dict(seq=self.seq, root=self.root, owner='', state=self.state),
                   ackSeq=self.seq - 1, ackRoot=self.seal, time=self.now,
                   history=self.history, budgetRoot=self.budget)
        check(same(math.decode(body), tip))
        for table, count in [('aj_ack', self.seq - 1), ('aj_budget', self.debits),
                             ('aj_unique', 2 + 1152 + 6 + 6)]:
            check(self.db.execute(f'select count(*) from {table}').fetchone()[0] == count)
        claim, = self.db.execute('select * from release_slice')
        check(claim == (1, self.slice, 'COMPLETE', self.now, '', self.root))

    def run(self):
        self.start()
        for revision in range(1, 289):
            self.cycle(revision)
            if revision == 1:
                self.recover()
            self.sales()
        self.finish()


def verify(first, second, *controls):
    check(len(controls) in (0, 2))
    paths = [Path(p).resolve(strict=True) for p in (first, second, *controls)]
    before = [snapshot(p) for p in paths]
    check(len({s[:2] for s in before}) == len(paths))
    with ExitStack() as stack:
        databases = []
        for index, path in enumerate(paths):
            db = stack.enter_context(closing(sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)))
            inspect(db, (OWNER if index < 2 else CONTROL) if controls else TABLES)
            databases.append(db)
        if controls:
            compare(*databases[2:], CONTROL)
            stopped(databases[0], databases[2])
        compare(*databases[:2], OWNER if controls else TABLES)
        Replay(databases[0]).run()
    check([snapshot(p) for p in paths] == before)


def main():
    try:
        check(len(sys.argv) in (3, 5))
        verify(*sys.argv[1:])
        verdict = 'MATCH'
    except Exception:
        verdict = 'INVALID_JOURNAL'
    print(json.dumps(dict(environment='OFFLINE', authorization='NOT_AUTHORIZED', verdict=verdict),
                     separators=(',', ':')))
    return int(verdict != 'MATCH')


if __name__ == '__main__':
    sys.exit(main())
