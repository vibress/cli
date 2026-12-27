"""Prepare a private Core bootstrap from an independently approved staged release."""
import argparse
import gzip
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
import tarfile
import tempfile
import zlib

DESCRIPTOR = 'vibress-release-descriptor.json'
SIGNER = 'https://github.com/vibress/vibress/.github/workflows/ghcr-publish.yml@refs/heads/main'
ISSUER = 'https://token.actions.githubusercontent.com'
FILES = {'compose.dist.yml', 'infrastructure/env.prod.example', 'scripts/install.sh',
         'scripts/backup.sh', 'scripts/restore.sh', 'scripts/backup-database.sh',
         'scripts/restore-database.sh'}
DIRS = {'.', './scripts', './infrastructure'}
MIB = 1024 * 1024


def require(ok, message):
    if not ok:
        raise ValueError(message)


def private_dir(path):
    require(path.is_absolute() and not any(ord(c) < 32 or ord(c) == 127 for c in str(path)), 'Expected absolute private directory')
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o077, 'Expected caller-owned private directory')


def read_private(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as handle:
        info = os.fstat(handle.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o077, 'Expected private regular asset')
        require(0 < info.st_size <= limit, 'Asset size limit')
        data = handle.read(limit + 1)
    require(0 < len(data) <= limit, 'Asset size limit')
    return data


def digest(data):
    return hashlib.sha256(data).hexdigest()


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'Duplicate descriptor key')
        result[key] = value
    return result


def invalid_constant(value):
    raise ValueError('Invalid JSON constant')


def inspect_bundle(data, compose_pin):
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as compressed:
        raw = compressed.read(16 * MIB + 1)
    require(len(raw) <= 16 * MIB, 'Expanded bundle limit')
    found = {}
    seen = set()
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as archive:
        for member in archive:
            name = member.name
            require(name not in seen and len(seen) < 10, 'Duplicate or excess archive member')
            seen.add(name)
            require(not member.pax_headers and not member.issparse() and not member.mode & 0o7000, 'Unsupported archive metadata')
            if name in DIRS:
                require(member.isdir() and member.size == 0, 'Invalid archive directory')
                continue
            require(name.startswith('./') and name[2:] in FILES and member.type in (tarfile.REGTYPE, tarfile.AREGTYPE), 'Unexpected archive member')
            require(0 < member.size <= 2 * MIB, 'Member size limit')
            with archive.extractfile(member) as handle:
                content = handle.read()
            require(len(content) == member.size, 'Truncated archive member')
            found[name[2:]] = content
    require(set(found) == FILES, 'Missing required bundle files')
    require('sha256:' + digest(found['compose.dist.yml']) == compose_pin, 'Compose digest mismatch')
    require(found['scripts/install.sh'].startswith(b'#!/usr/bin/env bash\n'), 'Unexpected installer entrypoint')
    return found['scripts/install.sh']


def cosign_verify_flags():
    proc = subprocess.run(['cosign', 'version'], capture_output=True, text=True, timeout=30)
    match = re.search(r'^GitVersion:\s+(v(\d+)\.\d+\.\d+(?:[+-].*)?)$', proc.stdout, re.MULTILINE)
    if proc.returncode != 0 or not match:
        raise ValueError('Unsupported or unparseable cosign version. Supported versions: v2.x (tested v2.6.1) and v3.x (tested v3.1.5).')
    major = int(match.group(2))
    if major not in (2, 3):
        raise ValueError(f'Unsupported cosign version ({match.group(1)}). Supported versions: v2.x (tested v2.6.1) and v3.x (tested v3.1.5).')
    return ['--new-bundle-format=false'] if major >= 3 else []


def prepare(stage, parent, version, revision, pin):
    require(len(version) <= 40 and re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', version, re.ASCII), 'Expected stable release version')
    require(re.fullmatch(r'[0-9a-f]{40}', revision) and re.fullmatch(r'[0-9a-f]{64}', pin), 'Expected independent release pins')
    private_dir(stage)
    private_dir(parent)
    archive = f'vibress-dist-v{version}.tar.gz'
    assets = {name: read_private(stage / name, limit) for name, limit in
              ((DESCRIPTOR, MIB), (DESCRIPTOR + '.sig', MIB), (DESCRIPTOR + '.pem', MIB), (archive, 100 * MIB))}
    require(digest(assets[DESCRIPTOR]) == pin, 'Descriptor digest mismatch')
    desc = json.loads(assets[DESCRIPTOR].decode('utf-8'), object_pairs_hook=unique, parse_constant=invalid_constant)
    require(isinstance(desc, dict) and type(desc.get('schemaVersion')) is int and desc['schemaVersion'] == 1 and
            (desc.get('repository'), desc.get('version'), desc.get('tag'), desc.get('revision'), desc.get('composeFile')) ==
            ('vibress/vibress', version, 'v' + version, revision, 'compose.dist.yml'), 'Descriptor identity mismatch')
    require(desc.get('distBundleSha256') == 'sha256:' + digest(assets[archive]), 'Bundle digest mismatch')
    output = Path(tempfile.mkdtemp(prefix=f'.vibress-bootstrap-v{version}.', dir=parent))
    try:
        for name, data in assets.items():
            (output / name).write_bytes(data)
            (output / name).chmod(0o600)
        subprocess.run(['cosign', 'verify-blob', *cosign_verify_flags(),
                        '--certificate', str(output / (DESCRIPTOR + '.pem')),
                        '--signature', str(output / (DESCRIPTOR + '.sig')), '--certificate-identity', SIGNER,
                        '--certificate-oidc-issuer', ISSUER, str(output / DESCRIPTOR)],
                       check=True, timeout=120, stdout=sys.stderr)
        installer = inspect_bundle(assets[archive], desc.get('composeSha256'))
        (output / 'bootstrap-install.sh').write_bytes(installer)
        (output / 'bootstrap-install.sh').chmod(0o600)
        (output / 'SHA256SUMS').write_text(f'{digest(assets[archive])}  {archive}\n{pin}  {DESCRIPTOR}\n', encoding='ascii')
        (output / 'SHA256SUMS').chmod(0o600)
        return output
    except BaseException:
        shutil.rmtree(output)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ('stage', 'output-parent'):
        parser.add_argument('--' + flag, type=Path, required=True)
    for flag in ('version', 'revision', 'descriptor-sha256'):
        parser.add_argument('--' + flag, required=True)
    args = parser.parse_args()
    try:
        print(prepare(args.stage, args.output_parent, args.version, args.revision, args.descriptor_sha256))
    except (ValueError, OSError, EOFError, tarfile.TarError, subprocess.SubprocessError, RecursionError, zlib.error) as error:
        print(f'Bootstrap preparation failed: {type(error).__name__}: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
