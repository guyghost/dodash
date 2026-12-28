"""Local V6 only: python3 -B early-native.py NEW_PRIVATE_DIRECTORY.

Requires the prebuilt pinned image on a native Linux x64 Docker host. Never
build, pull, deploy or sign. Keep the original databases even on failure.
"""
from contextlib import closing
from hashlib import file_digest
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import platform
import re
import shutil
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory


HERE = Path(__file__).resolve().parent
spec = spec_from_file_location('_qualification', HERE / 'early-check.py')
audit = module_from_spec(spec)
spec.loader.exec_module(audit)
check = audit.check
ROLES = {'owner': 'owner-AutonomousOwner', 'control': 'control-EarlyControl'}
RUN = """
(async () => {
  const {rehearseEarly} = await import('./early-workerd.mjs');
  const result = await rehearseEarly(process.argv[2]);
  console.log('V6_RESULT:' + JSON.stringify(result));
})().catch(() => { process.exitCode = 1; });
"""


def inventory(root):
    # Inspect only closed, locally created workerd state. Never let SQLite
    # checkpoint the source or ignore an uncheckpointed WAL via immutable=1.
    result = {}
    for role, name in ROLES.items():
        folder = root / 'do' / name
        check(folder.resolve(strict=True) == folder)
        db, = [p for p in folder.glob('*.sqlite') if p.name != 'metadata.sqlite']
        check(re.fullmatch('[a-f0-9]{64}\\.sqlite', db.name))
        files = {}
        for path in folder.glob(db.name + '*'):
            suffix = path.name[len(db.name):]
            check(suffix in ('', '-wal', '-shm') and not path.is_symlink() and path.is_file())
            info = path.stat()
            check(info.st_size <= 256 * 1024 * 1024 and info.st_nlink == 1)
            with path.open('rb') as stream:
                digest = file_digest(stream, 'sha256').hexdigest()
            files[suffix] = (info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns, digest)
        check(files[''][1] > 0)
        result[role] = db, files
    return result


def capture(root, destination):
    sources = inventory(root)
    destination.mkdir(mode=0o700)
    copies = []
    for role, (db, files) in sources.items():
        for suffix in ('a', 'b'):
            output = destination / f'{role}-{suffix}.sqlite'
            with TemporaryDirectory(dir=destination) as tmp:
                local = Path(tmp) / 'source.sqlite'
                for part in ('', '-wal'):
                    if part in files:
                        target = Path(str(local) + part)
                        shutil.copyfile(str(db) + part, target)
                        with target.open('rb') as stream:
                            check(file_digest(stream, 'sha256').hexdigest() == files[part][-1])
                # Reconstruct the transient shared-memory index on the copy.
                with closing(sqlite3.connect(local)) as source, closing(sqlite3.connect(output)) as backup:
                    source.execute('pragma trusted_schema=off')
                    source.backup(backup)
                    check(backup.execute('pragma journal_mode=delete').fetchone() == ('delete',))
            audit.snapshot(output)
            copies.append(output)
    check(inventory(root) == sources)
    return copies


def receipt(stdout):
    line, = [s for s in stdout.splitlines() if s.startswith('V6_RESULT:')]
    result = json.loads(line.removeprefix('V6_RESULT:'))
    ms = result.pop('ms')
    check(type(ms) is int and 0 < ms < 1800000)
    check(audit.same(result, dict(steps=288, phase='STOPPED', alarm=None,
                                  starts=3, requests=1750, stopped=True,
                                  image=audit.IMAGE_BINDING, profile='AMD64_4CPU',
                                  environment='OFFLINE', authorization='NOT_AUTHORIZED')))
    return ms


def main():
    os.umask(0o077)
    report = dict(environment='OFFLINE', authorization='NOT_AUTHORIZED')
    try:
        check(len(sys.argv) == 2)
        report['verdict'] = 'NATIVE_LINUX_X64_REQUIRED'
        check(sys.platform == 'linux' and platform.machine() == 'x86_64')
        report['verdict'] = 'INVALID_DIRECTORY'
        work = Path(sys.argv[1]).absolute()
        work.mkdir(mode=0o700)
        work = work.resolve(strict=True)
        root = work / 'offline'
        report['verdict'] = 'REHEARSAL_FAILED'
        # The existing harness owns deadlines and container cleanup. A killed
        # process or missing receipt is never retried or accepted as success.
        proc = subprocess.run(['node', '-', str(root)], cwd=HERE, input=RUN,
                              env={'PATH': os.environ['PATH'], 'HOME': str(work), 'TMPDIR': str(work)},
                              capture_output=True, text=True, check=True)
        report['ms'] = receipt(proc.stdout)
        report['verdict'] = 'INVALID_JOURNAL'
        audit.verify(*capture(root, work / 'copies'))
        report['verdict'] = 'MATCH'
    except Exception:
        report.setdefault('verdict', 'INVALID_INPUT')
    print(json.dumps(report, separators=(',', ':')))
    return int(report['verdict'] != 'MATCH')


if __name__ == '__main__':
    sys.exit(main())
