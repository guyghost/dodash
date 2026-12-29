"""Local unit and CLI refusals: python3 -B x64-check-test.py."""
from contextlib import closing
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().with_name('x64-check.py')
spec = spec_from_file_location('_x64', SCRIPT)
x64 = module_from_spec(spec)
spec.loader.exec_module(x64)
OBSERVED = dict(owner='15d62468-5485-4db8-8ed6-7f57d854c120',
                control='25d62468-5485-4db8-8ed6-7f57d854c120', probeAt=1798588800000)


def journal(db):
    # Small, actually chained fragment fixture, not a qualification journal.
    math = x64.audit.math
    db.executescript('''create table aj_log(seq,parts,root);
                        create table aj_chunk(seq,part,body);
                        create table aj_ack(seq,root,time,seal);''')
    rows = [('RESULT', '{"raw":"' + 'x' * 65536 + '"}'), ('WATCH', 'null'),
            ('CANDIDATE', '{"step":{"z":1e-7,"a":true}}'), ('PUBLISH', '{"book":{}}'),
            ('BOOK', '{"raw":{},"fill":null,"book":{}}'), ('FINISH', '{"accounts":[]}')]
    root = seal = math.GENESIS
    for seq, (kind, text) in enumerate(rows, 1):
        event, state, payload = dict(type=kind, now=seq), dict(lastAt=seq), math.decode(text)
        root = math.digest([root, seq, event, state, payload])
        raw = math.encode(dict(seq=seq, root=root, event=event, state=state, payload=payload))
        parts = [raw[i:i+65536] for i in range(0, len(raw), 65536)]
        db.execute('insert into aj_log values(?,?,?)', (seq, len(parts), root))
        for part, chunk in reversed(list(enumerate(parts))):
            db.execute('insert into aj_chunk values(?,?,?)', (seq, part, chunk))
        if seq < len(rows):
            seal = math.digest([seal, seq, root, seq])
            db.execute('insert into aj_ack values(?,?,?,?)', (seq, root, seq, seal))
    return sha256(''.join(text for kind, text in rows if kind != 'WATCH').encode()).hexdigest()


class Check(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.paths = [Path(tmp.name) / f'private-{i}' for i in range(5)]
        self.observed = self.paths[-1]
        self.observed.write_text(json.dumps(OBSERVED))
        for i, path in enumerate(self.paths[:4]):
            with closing(sqlite3.connect(path)) as db, db:
                if i < 2:
                    db.execute('create table early_owner(version,probe)')
                    db.execute('insert into early_owner values(:owner,:probeAt)', OBSERVED)
                    self.digest = journal(db)
                else:
                    db.execute('create table early_control(version)')
                    db.execute('insert into early_control values(:control)', OBSERVED)
        for path in self.paths:
            path.chmod(0o600)

    def test_exact_payload_bytes_and_chain(self):
        with x64.readonly(self.paths[0]) as db:
            self.assertEqual(x64.ordered_payloads(db), self.digest)
        with closing(sqlite3.connect(self.paths[0])) as db, db:
            db.execute('delete from aj_chunk where seq=1 and part=1')
        with x64.readonly(self.paths[0]) as db, self.assertRaises(ValueError):
            x64.ordered_payloads(db)

    def test_reference_required_even_after_paired_audit(self):
        with patch.object(x64.audit, 'verify') as paired, self.assertRaises(ValueError):
            x64.verify(*self.paths)
        paired.assert_called_once_with(*self.paths[:4])

    def test_independent_pair_and_minute(self):
        # Isolate the additional checks: the reduced fixture cannot pass the full audit.
        with patch.object(x64.audit, 'verify'), patch.object(x64, 'EXPECTED', self.digest):
            x64.verify(*self.paths)
            for change in [dict(owner='3' + OBSERVED['owner'][1:]),
                           dict(control='4' + OBSERVED['control'][1:]),
                           dict(probeAt=OBSERVED['probeAt'] + 60000)]:
                self.observed.write_text(json.dumps(OBSERVED | change))
                with self.assertRaises(ValueError):
                    x64.verify(*self.paths)

    def test_private_input_stable_through_final_pass(self):
        def change(*_):
            self.observed.write_text(json.dumps(OBSERVED) + ' ')
        with patch.object(x64.audit, 'verify', side_effect=change), patch.object(x64, 'EXPECTED', self.digest):
            with self.assertRaises(ValueError):
                x64.verify(*self.paths)

    def test_observations_are_closed_and_typed(self):
        text = json.dumps(OBSERVED)
        for bad in [text[:-1] + ',"owner":"' + OBSERVED['owner'] + '"}', text + ' ' * 1024,
                    *[json.dumps(OBSERVED | patch_) for patch_ in
                      [dict(probeAt=True), dict(probeAt=float(OBSERVED['probeAt'])),
                       dict(probeAt=OBSERVED['probeAt'] + 1), dict(extra=1),
                       dict(owner='invalid'), dict(control=OBSERVED['owner'])]]]:
            self.observed.write_text(bad)
            with self.assertRaises(ValueError):
                x64.versions(self.observed)

    def test_no_aliases_public_files_or_sidecars(self):
        with patch.object(x64.audit, 'verify') as paired:
            with self.assertRaises(ValueError):
                x64.verify(self.paths[1], *self.paths[1:])
            self.observed.chmod(0o644)
            with self.assertRaises(ValueError):
                x64.verify(*self.paths)
            self.observed.chmod(0o600)
            Path(str(self.paths[3]) + '-wal').touch()
            with self.assertRaises(ValueError):
                x64.verify(*self.paths)
            paired.assert_not_called()

    def test_real_cli_incomplete_journal_never_leaks(self):
        for args in (self.paths, self.paths[:2], [*self.paths[:4], 'missing-private-file']):
            proc = subprocess.run([sys.executable, '-B', SCRIPT, *args], capture_output=True, text=True)
            self.assertEqual((proc.returncode, proc.stderr), (1, ''))
            self.assertEqual(json.loads(proc.stdout), dict(environment='OFFLINE',
                             authorization='NOT_AUTHORIZED', verdict='INVALID_JOURNAL'))


if __name__ == '__main__':
    unittest.main()
