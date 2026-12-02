#!/usr/bin/env python3
"""Manage private staged CLI versions; never modify a Core deployment."""
import argparse
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile

import cli_distribution as dist

STATE = 'active.json'
FILES = (*dist.PAYLOAD, 'receipt.json', 'bin/vibress')
DIRECTORIES = {'bin', 'dist'}
NAME = re.compile(r'vibress-cli-v[0-9]+\.[0-9]+\.[0-9]+-[A-Za-z0-9_]+', re.ASCII)


def private_dir(path):
    info = path.lstat()
    dist.require(path.is_absolute() and stat.S_ISDIR(info.st_mode) and
                 info.st_uid == os.geteuid() and not info.st_mode & 0o077,
                 'Expected an absolute caller-owned private directory')


@contextmanager
def locked(root):
    private_dir(root)
    fd = os.open(root / '.lifecycle.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(fd, 'rb+') as handle:
        info = os.fstat(handle.fileno())
        dist.require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and
                     not info.st_mode & 0o077, 'Invalid lifecycle lock')
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def check_record(record):
    dist.require(isinstance(record, dict) and set(record) == {'name', 'version', 'revision', 'archiveSha256', 'files'}, 'Invalid version record')
    dist.require(all(isinstance(record[k], str) for k in ('name', 'version', 'revision', 'archiveSha256')), 'Invalid version identity')
    dist.validate_identity(record['version'], record['revision'])
    dist.require(NAME.fullmatch(record['name']) and record['name'].startswith(f"vibress-cli-v{record['version']}-") and
                 dist.SHA256.fullmatch(record['archiveSha256']), 'Invalid version identity')
    dist.require(isinstance(record['files'], dict) and set(record['files']) == set(FILES) and
                 all(isinstance(v, str) and dist.SHA256.fullmatch(v) for v in record['files'].values()), 'Invalid file inventory')


def load(root):
    try:
        info = (root / STATE).lstat()
        dist.require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and
                     stat.S_IMODE(info.st_mode) == 0o600, 'Invalid lifecycle state permissions')
        data = dist.read_regular(root / STATE, dist.MAX_FILE)
    except FileNotFoundError:
        return {'active': None, 'previous': None}
    state = dist.json_object(data)
    dist.require(set(state) == {'active', 'previous'} and state['active'] is not None, 'Invalid lifecycle state')
    for record in state.values():
        if record is not None:
            check_record(record)
    dist.require(state['previous'] is None or state['previous']['name'] != state['active']['name'], 'Duplicate lifecycle selection')
    return state


def inspect(root, name):
    dist.require(isinstance(name, str) and NAME.fullmatch(name), 'Invalid staged directory name')
    target = root / name
    private_dir(target)
    dist.require({p.name for p in target.iterdir()} == {'LICENSE', 'package.json', 'receipt.json', *DIRECTORIES}, 'Unexpected staged entries')
    for directory in DIRECTORIES:
        private_dir(target / directory)
        expected = {Path(f).name for f in FILES if f.startswith(directory + '/')}
        dist.require({p.name for p in (target / directory).iterdir()} == expected, 'Unexpected staged entries')
    result = {}
    for name in FILES:
        path = target / name
        info = path.lstat()
        mode = 0o700 if name == 'bin/vibress' else 0o600
        dist.require(info.st_uid == os.geteuid() and stat.S_ISREG(info.st_mode) and
                     stat.S_IMODE(info.st_mode) == mode, 'Invalid staged file ownership or mode')
        result[name] = dist.read_regular(path, dist.MAX_FILE)
    dist.require(result['bin/vibress'] == dist.LAUNCHER.encode(), 'Staged launcher mismatch')
    return result


def approved_record(root, name, archive, version, revision, pin):
    expected = dist.verify(dist.read_regular(archive, dist.MAX_ARCHIVE), version, revision, pin)
    actual = inspect(root, name)
    dist.require(all(actual[k] == v for k, v in expected.items()), 'Staged payload mismatch')
    receipt = dist.json_object(actual['receipt.json'])
    dist.require(receipt == {'version': version, 'revision': revision, 'archiveSha256': pin}, 'Staged receipt mismatch')
    record = {'name': name, **receipt, 'files': {k: dist.digest(v) for k, v in actual.items()}}
    check_record(record)
    return record


def verify_record(root, record):
    check_record(record)
    actual = inspect(root, record['name'])
    dist.require(record['files'] == {k: dist.digest(v) for k, v in actual.items()}, 'Staged version changed after selection')
    return root / record['name'] / 'bin/vibress'


def save(root, state):
    fd, temporary = tempfile.mkstemp(prefix='.selection-', dir=root)
    path = Path(temporary)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write((json.dumps(state, sort_keys=True) + '\n').encode())
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(path, root / STATE)
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        path.unlink(missing_ok=True)


def select(root, archive, version, revision, pin, name=None, rollback=False):
    with locked(root):
        state = load(root)
        if rollback:
            previous = state['previous']
            dist.require(previous is not None, 'No previous selection')
            name = previous['name']
        record = approved_record(root, name, archive, version, revision, pin)
        if rollback:
            dist.require(record == previous, 'Previous selection does not match approved archive')
        if state['active'] == record:
            return state
        dist.require(state['active'] is None or state['active']['name'] != name, 'Active selection changed; stage a fresh copy')
        state = {'active': record, 'previous': state['active']}
        save(root, state)
        return state


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True, type=Path)
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('activate', 'rollback'):
        sub = commands.add_parser(name)
        if name == 'activate':
            sub.add_argument('--staged-name', required=True)
        sub.add_argument('--archive', required=True, type=Path)
        sub.add_argument('--version', required=True)
        sub.add_argument('--revision', required=True)
        sub.add_argument('--approved-sha256', required=True)
    commands.add_parser('status')
    run = commands.add_parser('run')
    run.add_argument('args', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    try:
        if args.command in ('activate', 'rollback'):
            state = select(args.root, args.archive, args.version, args.revision, args.approved_sha256,
                           getattr(args, 'staged_name', None), args.command == 'rollback')
            print(json.dumps(state, sort_keys=True))
        else:
            with locked(args.root):
                state = load(args.root)
                if args.command == 'status':
                    print(json.dumps(state, sort_keys=True))
                    return 0
                dist.require(state['active'] is not None, 'No active CLI selection')
                launcher = verify_record(args.root, state['active'])
            forwarded = args.args[1:] if args.args[:1] == ['--'] else args.args
            os.execv(launcher, [str(launcher), *forwarded])
    except (ValueError, OSError, RuntimeError, UnicodeError, dist.zipfile.BadZipFile) as error:
        print(f'CLI lifecycle failed: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
