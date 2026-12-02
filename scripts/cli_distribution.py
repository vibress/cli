#!/usr/bin/env python3
"""Preview packaging/staging for compiled Core CLI; no network or code execution."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile

MODULES = ('cli.js', 'doctor.js', 'i18n.js', 'lock.js')
PAYLOAD = ('LICENSE', 'package.json', *(f'dist/{name}' for name in MODULES))
MANIFEST = 'manifest.json'
MAX_FILE = 2 * 1024 * 1024
MAX_ARCHIVE = 16 * 1024 * 1024
VERSION = re.compile(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', re.ASCII)
REVISION = re.compile(r'[0-9a-f]{40}', re.ASCII)
SHA256 = re.compile(r'[0-9a-f]{64}', re.ASCII)
LAUNCHER = '''#!/usr/bin/env bash
set -euo pipefail
if [[ -L "${BASH_SOURCE[0]}" ]]; then
  printf '%s\\n' 'Invoke the installed launcher directly, not through a symlink.' >&2
  exit 4
fi
location=${BASH_SOURCE[0]%/*}
[[ "$location" != "${BASH_SOURCE[0]}" ]] || location=.
root=$(CDPATH= cd -- "$location/.." && pwd -P) || exit 4
if ! command -v node >/dev/null 2>&1; then
  printf '%s\\n' 'Node.js 24 or newer is required.' >&2
  exit 4
fi
version=$(node --version) || exit 4
if [[ ! "$version" =~ ^v([0-9]+)\\. ]] || (( 10#${BASH_REMATCH[1]} < 24 )); then
  printf '%s\\n' 'Node.js 24 or newer is required.' >&2
  exit 4
fi
exec node "$root/dist/cli.js" "$@"
'''


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_regular(path, limit):
    # Open without following a leaf symlink or blocking on a FIFO. Callers
    # must control all ancestor directories and the local environment.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        require(stat.S_ISREG(os.fstat(stream.fileno()).st_mode), 'Expected a regular file')
        data = stream.read(limit + 1)
    require(0 < len(data) <= limit, 'Empty or oversized file')
    return data


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'Duplicate JSON key')
        result[key] = value
    return result


def json_object(data):
    result = json.loads(data.decode('utf-8'), object_pairs_hook=unique_object)
    require(isinstance(result, dict), 'Expected JSON object')
    return result


def validate_identity(version, revision):
    require(len(version) <= 40 and VERSION.fullmatch(version), 'Expected exact stable version')
    require(REVISION.fullmatch(revision), 'Expected lowercase source revision')


def validate_package(data, version):
    package = json_object(data)
    require(package.get('name') == '@vibress/cli' and package.get('version') == version,
            'Core CLI package identity mismatch')
    require(package.get('type') == 'module' and package.get('bin') == {'vibress': './dist/cli.js'},
            'Unexpected Core entrypoint')
    for field in ('dependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies'):
        require(not package.get(field), 'Runtime dependency contract changed')


def build(core, version, revision, output):
    """Package already-built output from a trusted, independently verified checkout."""
    validate_identity(version, revision)
    core = core.absolute()
    # Confirm the source identity; the caller is still responsible for a fresh
    # build in an isolated checkout, since ignored dist bytes are not Git data.
    def git(*args):
        return subprocess.check_output(['git', '-C', str(core), *args], text=True, stderr=subprocess.PIPE).strip()
    require(Path(git('rev-parse', '--show-toplevel')) == core.resolve(), 'Expected Core repository root')
    require(git('rev-parse', 'HEAD') == revision, 'Core checkout revision mismatch')
    require(not git('status', '--porcelain', '--untracked-files=normal'), 'Core checkout must be clean')
    package_dir = core / 'packages/cli'
    dist = package_dir / 'dist'
    for directory in (core, core / 'packages', package_dir, dist):
        require(directory.is_dir() and not directory.is_symlink(), 'Expected real build directory')
    # A new JS runtime module changes the reviewed packaging contract. Fail
    # closed rather than silently shipping an incomplete or expanded runtime.
    require({p.name for p in dist.glob('*.js')} == set(MODULES), 'Unexpected compiled JS inventory')
    payload = {'LICENSE': read_regular(core / 'LICENSE', MAX_FILE),
               'package.json': read_regular(package_dir / 'package.json', MAX_FILE)}
    payload.update({f'dist/{name}': read_regular(dist / name, MAX_FILE) for name in MODULES})
    validate_package(payload['package.json'], version)
    manifest = {'schemaVersion': 1, 'repository': 'vibress/vibress', 'version': version,
                'revision': revision, 'entrypoint': 'dist/cli.js',
                'files': {name: digest(data) for name, data in payload.items()}}
    payload[MANIFEST] = (json.dumps(manifest, sort_keys=True, separators=(',', ':')) + '\n').encode()
    # Stable ordering, timestamp, compression and permissions. Do not copy
    # metadata, paths, symlinks, source files or local secrets into the archive.
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', compression=zipfile.ZIP_STORED) as archive:
        for name, data in sorted(payload.items()):
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            archive.writestr(info, data)
    data = buffer.getvalue()
    require(len(data) <= MAX_ARCHIVE, 'Archive too large')
    # Exclusive creation: never replace an existing output or a symlink.
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
    except BaseException:
        output.unlink()
        raise
    return digest(data)


def verify(data, version, revision, approved_sha256):
    validate_identity(version, revision)
    require(SHA256.fullmatch(approved_sha256), 'Expected independently approved SHA-256')
    require(digest(data) == approved_sha256, 'Archive does not match approved digest')
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        expected = set(PAYLOAD) | {MANIFEST}
        require(len(infos) == len(expected) and {i.filename for i in infos} == expected,
                'Unexpected, duplicate or missing archive entry')
        files = {}
        for info in infos:
            require(info.orig_filename == info.filename and info.create_system == 3 and
                    stat.S_ISREG(info.external_attr >> 16) and not info.is_dir(), 'Non-regular archive entry')
            require(info.compress_type == zipfile.ZIP_STORED and not (info.flag_bits & 1) and
                    0 < info.file_size <= MAX_FILE and info.compress_size == info.file_size,
                    'Unsupported archive encoding or size')
            with archive.open(info) as stream:
                content = stream.read(MAX_FILE + 1)
            require(len(content) == info.file_size, 'Archive size mismatch')
            files[info.filename] = content
    manifest = json_object(files.pop(MANIFEST))
    expected_manifest = {'schemaVersion': 1, 'repository': 'vibress/vibress', 'version': version,
                         'revision': revision, 'entrypoint': 'dist/cli.js',
                         'files': {name: digest(content) for name, content in files.items()}}
    require(type(manifest.get('schemaVersion')) is int and manifest == expected_manifest,
            'Manifest or content identity mismatch')
    validate_package(files['package.json'], version)
    return files


def stage(archive_path, version, revision, approved_sha256, parent):
    """Stage verified bytes; never activate globally or execute the CLI."""
    parent_stat = parent.lstat()
    require(parent.is_absolute() and stat.S_ISDIR(parent_stat.st_mode) and
            parent_stat.st_uid == os.geteuid() and not parent_stat.st_mode & 0o077,
            'Output parent must be an absolute caller-owned private directory')
    files = verify(read_regular(archive_path, MAX_ARCHIVE), version, revision, approved_sha256)
    root = Path(tempfile.mkdtemp(prefix=f'vibress-cli-v{version}-', dir=parent))
    try:
        (root / 'dist').mkdir(mode=0o700)
        (root / 'bin').mkdir(mode=0o700)
        for name, data in files.items():
            fd = os.open(root / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'wb') as stream:
                stream.write(data)
        receipt = {'version': version, 'revision': revision, 'archiveSha256': approved_sha256}
        (root / 'receipt.json').write_text(json.dumps(receipt, sort_keys=True) + '\n', encoding='utf-8')
        (root / 'receipt.json').chmod(0o600)
        launcher = root / 'bin/vibress'
        launcher.write_text(LAUNCHER, encoding='utf-8')
        launcher.chmod(0o700)
    except BaseException:
        shutil.rmtree(root)
        raise
    return root


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    pack = sub.add_parser('pack', help='package a trusted, already-built Core checkout')
    pack.add_argument('--core', type=Path, required=True)
    pack.add_argument('--output', type=Path, required=True)
    prepare = sub.add_parser('stage', help='stage an independently approved local archive')
    prepare.add_argument('--archive', type=Path, required=True)
    prepare.add_argument('--approved-sha256', required=True)
    prepare.add_argument('--output-parent', type=Path, required=True)
    for command in (pack, prepare):
        command.add_argument('--version', required=True)
        command.add_argument('--revision', required=True)
    args = parser.parse_args()
    try:
        if args.command == 'pack':
            print(build(args.core, args.version, args.revision, args.output))
        else:
            print(stage(args.archive, args.version, args.revision, args.approved_sha256, args.output_parent))
    except (ValueError, OSError, UnicodeError, zipfile.BadZipFile, RuntimeError, subprocess.CalledProcessError) as error:
        print(f'CLI distribution failed: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
