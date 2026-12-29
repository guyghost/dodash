"""Offline V6-CF2: x64-check.py OWNER_A OWNER_B CONTROL_A CONTROL_B VERSIONS_JSON.

Use closed private exports and an independently recorded version pair and UTC
probe minute. This does not certify their provenance, the host, or deployment.
"""
from contextlib import closing
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys


spec = spec_from_file_location('_qualification', Path(__file__).resolve().with_name('early-check.py'))
audit = module_from_spec(spec)
spec.loader.exec_module(audit)
check = audit.check
EXPECTED = 'ecbd243abc8b4f2837edd1438cadf91fca38a207172ec1be8ff80f77537d4ff0'
PAYLOADS = {'RESULT', 'CANDIDATE', 'PUBLISH', 'BOOK', 'FINISH'}


def private(path):
    info = path.lstat()
    check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid())
    check(stat.S_IMODE(info.st_mode) in (0o400, 0o600))
    return audit.snapshot(path)


def unique(pairs):
    fields = dict(pairs)
    check(len(fields) == len(pairs))
    return fields


def versions(path):
    with path.open('rb') as stream:
        raw = stream.read(1025)
    check(len(raw) <= 1024)
    observed = json.loads(raw.decode('utf-8'), object_pairs_hook=unique)
    check(type(observed) is dict and observed.keys() == {'owner', 'control', 'probeAt'})
    owner, control, probe = observed['owner'], observed['control'], observed['probeAt']
    check(owner != control and all(type(v) is str and re.fullmatch(audit.UUID, v)
                                   for v in (owner, control)))
    check(type(probe) is int and probe % 60000 == 0)
    return owner, control, probe


def ordered_payloads(db):
    # journal() proves encode(decode(row)) == row, including decimal spelling
    # and key order. Feed only the exact payload JSON, without a row or delimiter.
    count, = db.execute('select count(*) from aj_log').fetchone()
    digest = sha256()
    for _, _, _, event, _, payload in audit.math.journal(db, count):
        if event['type'] in PAYLOADS:
            digest.update(audit.math.encode(payload).encode('ascii'))
    return digest.hexdigest()


def readonly(path):
    return closing(sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True))


def verify(owner_a, owner_b, control_a, control_b, observed):
    paths = [Path(p).absolute() for p in (owner_a, owner_b, control_a, control_b, observed)]
    before = [private(p) for p in paths]
    check(len({s[:2] for s in before}) == 5)
    owner, control, probe = versions(paths[4])
    # verify() checks the full schemas, both STOP records and both logical pairs
    # for equality. Only one owner needs a second pass for the reference digest.
    audit.verify(*paths[:4])
    for index, path in enumerate(paths[:4]):
        with readonly(path) as db:
            db.execute('pragma trusted_schema=off')
            db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 131072)
            if index < 2:
                check(db.execute('select version,probe from early_owner').fetchmany(2) == [(owner, probe)])
                if index == 0:
                    check(ordered_payloads(db) == EXPECTED)
            else:
                check(db.execute('select version from early_control').fetchmany(2) == [(control,)])
    check([private(p) for p in paths] == before)


def main():
    try:
        check(len(sys.argv) == 6)
        verify(*sys.argv[1:])
        verdict = 'MATCH'
    except Exception:
        verdict = 'INVALID_JOURNAL'
    print(json.dumps(dict(environment='OFFLINE', authorization='NOT_AUTHORIZED', verdict=verdict),
                     separators=(',', ':')))
    return int(verdict != 'MATCH')


if __name__ == '__main__':
    sys.exit(main())
