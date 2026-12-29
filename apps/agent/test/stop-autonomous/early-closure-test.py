"""V6-F2: python3 -B early-closure-test.py. Terminal fixtures, not economic evidence."""
from datetime import datetime, timezone
from importlib.util import module_from_spec, spec_from_file_location
from itertools import combinations
from pathlib import Path
import sqlite3
import unittest


spec = spec_from_file_location('_qualification', Path(__file__).with_name('early-check.py'))
audit = module_from_spec(spec)
spec.loader.exec_module(audit)
FIRST = int(datetime(2026, 12, 28, 22, tzinfo=timezone.utc).timestamp()) * 1000
LAST = int(datetime(2027, 1, 2, 22, tzinfo=timezone.utc).timestamp()) * 1000
M = FIRST + 60000
IDS = dict(owner='b1000000-abcd-4000-8000-000000000001',
           controller='b2000000-abcd-4000-9000-000000000002',
           opening='b3000000-abcd-4000-a000-000000000003',
           pulse='b4000000-abcd-4000-b000-000000000004',
           closing='b5000000-abcd-4000-8000-000000000005')


def records(probe=M, **ids):
    owner, controller, opening, pulse, closing = (IDS | ids).values()
    t = probe + 1000
    return [dict(id=1, version=owner, image=audit.IMAGE_BINDING, probe=probe, started=t,
                 stamp=t+10000, phase='STOPPED', due=0, pulse=pulse, steps=288, finished=t+11000,
                 opening=opening, controller=controller, closing=closing),
            dict(id=1, phase='STOPPED', started=t, stamp=t+10000, due=0, version=controller,
                 probe=probe, opening=opening, owner=owner, pulse=pulse, closing=closing, finished=t+11000)]


class Closure(unittest.TestCase):
    def database(self, side, row, change=lambda sql: sql, full=False):
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        table = ('early_owner', 'early_control')[side]
        fields = [k + (' INTEGER' if type(v) is int else ' TEXT') for k, v in row.items()]
        fields[0] += ' PRIMARY KEY'
        db.execute(change(f'create table {table} ({",".join(fields)}) strict'))
        db.execute(f'insert into {table} values ({",".join("?" for _ in row)})', tuple(row.values()))
        if full:
            # Enough structure to exercise inspect() and compare(), never Replay.
            db.execute('create table _cf_METADATA(key integer primary key,value)')
            db.execute('insert into _cf_METADATA values(1,null)')
            if side == 0:
                for name, (names, width) in audit.TABLES.items():
                    cols = names.split()
                    db.execute(f'create table {name} ({",".join(cols)},primary key({",".join(cols[:width])}))')
                db.executemany('insert into aj_log(seq) values (?)', ((i,) for i in range(1, 2309)))
        db.commit()
        return db

    def verdict(self, rows, valid):
        pair = [self.database(i, row) for i, row in enumerate(rows)]
        if valid:
            audit.stopped(*pair)
        else:
            with self.assertRaises(ValueError):
                audit.stopped(*pair)
        for db in pair:
            db.close()

    def test_receipts_not_remote_clock_order(self):
        for delta in (0, 1, -1, 10, -10):
            with self.subTest(delta=delta):
                rows = records()
                for field in ('started', 'stamp', 'finished'):
                    rows[0][field] += delta
                self.verdict(rows, True)
        self.verdict(records(owner=IDS['owner'].replace('-4000-', '-1000-')), True)

    def test_crossed_pair_and_independent_substitutions(self):
        other = records(opening='bb000000-abcd-4000-8000-000000000009')
        self.verdict([records()[0], other[1]], False)
        self.verdict([records()[0], records(M + 60000)[1]], False)
        for side in (0, 1):
            for field in ('opening', 'version', 'pulse', 'closing', ('controller', 'owner')[side]):
                with self.subTest(side=side, field=field):
                    rows = records()
                    rows[side][field] = 'bb000000-abcd-4000-8000-000000000009'
                    self.verdict(rows, False)

    def test_five_distinct_valid_identifiers_even_when_both_records_agree(self):
        for left, right in combinations(IDS, 2):
            with self.subTest(left=left, right=right):
                self.verdict(records(**{left: IDS[right]}), False)
        for field, value in IDS.items():
            bad = ['', value.upper(), value + '\n', value[:19] + '7' + value[20:],
                   value[:14] + ('0' if field in ('owner', 'controller') else '5') + value[15:]]
            for malformed in bad:
                with self.subTest(field=field, malformed=malformed):
                    self.verdict(records(**{field: malformed}), False)

    def test_probe_utc_and_last_permitted_minute(self):
        for probe, valid in [(FIRST-60000, False), (FIRST, True), (M+1, False),
                             (LAST-1800000, True), (LAST-1740000, False)]:
            with self.subTest(probe=probe):
                self.verdict(records(probe), valid)
        for side in (0, 1):
            for end in (LAST-1, LAST, LAST+1):
                rows = records(LAST-1800000)
                rows[side].update(stamp=LAST-100, finished=end)
                self.verdict(rows, end < LAST)

    def test_local_deadlines_on_each_clock(self):
        for side in (0, 1):
            for start, pulse, finish, valid in [
                    (-1, 0, 0, False), (0, 0, 0, True), (59999, 59999, 59999, True),
                    (60000, 60000, 60000, False), (1, 0, 1, False), (0, 1, 0, False),
                    (0, 10, 60009, True), (0, 10, 60010, False), (0, 10, 60011, False),
                    (100, 1800000, 1800099, True), (100, 1800000, 1800100, False),
                    (100, 1800000, 1800101, False)]:
                with self.subTest(side=side, start=start, pulse=pulse, finish=finish):
                    rows = records()
                    rows[side].update(started=M+start, stamp=M+pulse, finished=M+finish)
                    self.verdict(rows, valid)

    def test_terminal_fields_and_singleton(self):
        for side, row in enumerate(records()):
            for field, value in [('id', 2), ('phase', 'STOPPING'), ('phase', 'FAILED'), ('due', 1),
                                 ('stamp', str(M+1000)), ('finished', 'invalid')]:
                rows = records()
                rows[side][field] = value
                self.verdict(rows, False)
            if side == 0:
                for replacement in [dict(steps=287), dict(image='sha256:' + '0'*64)]:
                    self.verdict([row | replacement, records()[1]], False)
            pair = [self.database(i, r) for i, r in enumerate(records())]
            table = ('early_owner', 'early_control')[side]
            pair[side].execute(f'delete from {table}')
            with self.assertRaises(ValueError):
                audit.stopped(*pair)

    def test_new_schema_required_and_both_copies_cover_receipts(self):
        for side, schema in enumerate((audit.OWNER, audit.CONTROL)):
            row = records()[side]
            name = ('early_owner', 'early_control')[side]
            legacy = dict(list(row.items())[:(11, 6)[side]])
            renamed = {('other' if k == 'closing' else k): v for k, v in row.items()}
            swapped = dict(row)
            swapped['opening'] = swapped.pop('opening')
            for invalid in [legacy, renamed, swapped, row | {'extra': 1}]:
                db = self.database(side, invalid, full=True)
                with self.assertRaises(ValueError):
                    audit.inspect(db, schema)
            db = self.database(side, row, lambda s: s.replace('closing TEXT', 'closing ANY'), full=True)
            with self.assertRaises(ValueError):
                audit.inspect(db, schema)
            left = self.database(side, row, full=True)
            right = self.database(side, row, full=True)
            audit.inspect(left, schema)
            audit.inspect(right, schema)
            audit.compare(left, right, schema)
            other = self.database(side, row, full=True)
            other.execute(f'update {name} set closing=?', (IDS['opening'],))
            other.commit()
            audit.inspect(other, schema)
            with self.assertRaises(ValueError):
                audit.compare(left, other, schema)


if __name__ == '__main__':
    unittest.main()
