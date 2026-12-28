"""V6 local harness tests only. Never invoke Docker or a Worker."""
from contextlib import closing, ExitStack, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import runpy
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


native = runpy.run_path(str(Path(__file__).with_name('early-native.py')))


class NativeTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(TemporaryDirectory())).resolve()
        self.output = self.root / 'out'
        self.stack = stack

    def test_v6_host_and_reused_directory_refused_before_node(self):
        for host, code in [('aarch64', 'NATIVE_LINUX_X64_REQUIRED'), ('x86_64', 'INVALID_DIRECTORY')]:
            with (patch.object(sys, 'argv', ['test', str(self.root)]),
                  patch.object(sys, 'platform', 'linux'), patch('platform.machine', return_value=host),
                  patch('os.umask'), patch('subprocess.run') as run, redirect_stdout(StringIO()) as out):
                self.assertEqual(native['main'](), 1)
                self.assertEqual(json.loads(out.getvalue())['verdict'], code)
                run.assert_not_called()

    def test_v6_single_complete_receipt_only(self):
        result = dict(phase='STOPPED', alarm=None, steps=288, ms=1799999,
                      starts=3, requests=1750, stopped=True, profile='AMD64_4CPU',
                      environment='OFFLINE', authorization='NOT_AUTHORIZED',
                      image=native['audit'].IMAGE_BINDING)
        def line(**changes):
            return 'V6_RESULT:' + json.dumps(result | changes) + '\n'
        receipt = native['receipt']
        self.assertEqual(receipt(line()), 1799999)
        for invalid in ['', line() * 2, line(ms=1800000), line(alarm=0), line(stopped=1),
                        line(steps=287), line(requests=1746), line(phase='FAILED'),
                        line(profile='ARM64'), line(authorization='AUTHORIZED')]:
            with self.assertRaises(ValueError):
                receipt(invalid)

    def test_v6_capture_replays_committed_wal_without_touching_original(self):
        for role, name in native['ROLES'].items():
            folder = self.root / 'do' / name
            folder.mkdir(parents=True)
            path = folder / ('a' * 64 + '.sqlite')
            db = self.stack.enter_context(closing(sqlite3.connect(path)))
            db.execute('pragma journal_mode=wal')
            db.execute('create table marker(name text)')
            db.execute('insert into marker values(?)', (role,))
            db.commit()
            self.assertGreater(Path(str(path) + '-wal').stat().st_size, 0)
        inventory = native['inventory'](self.root)
        copies = native['capture'](self.root, self.output)
        self.assertEqual(len(copies), 4)
        self.assertEqual(native['inventory'](self.root), inventory)
        for path in copies:
            with closing(sqlite3.connect(path.as_uri() + '?immutable=1', uri=True)) as db:
                self.assertEqual(db.execute('select * from marker').fetchall(), [(path.name.split('-')[0],)])
        with self.assertRaises(FileExistsError):
            native['capture'](self.root, self.output)
        with self.assertRaises(ValueError):
            native['audit'].verify(*copies)
        (folder / ('b' * 64 + '.sqlite')).touch()
        with self.assertRaises(ValueError):
            native['inventory'](self.root)


if __name__ == '__main__':
    unittest.main()
