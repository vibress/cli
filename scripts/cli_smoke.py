"""Explicit smoke test of a verified CLI; no deployment operations or selection."""
import argparse
from pathlib import Path
import platform
import re
import subprocess
import sys
import tempfile
import json

import cli_distribution as dist
import cli_lifecycle as life

HOST_ARCH = {'x86_64': 'x64', 'aarch64': 'arm64'}
MAX_REPORT = 4096


def validate_report(raw, version, arch):
    dist.require(0 < len(raw) <= MAX_REPORT, 'Missing or oversized CLI version output')
    report = dist.json_object(raw)
    dist.require(set(report) == {'version', 'node', 'platform', 'arch'}, 'Unexpected CLI version fields')
    dist.require(report['version'] == version and report['platform'] == 'linux' and report['arch'] == arch,
                 'CLI version or platform mismatch')
    node = report['node']
    match = re.fullmatch(r'v([0-9]{1,3})\.[0-9]{1,6}\.[0-9]{1,6}', node, re.ASCII) if isinstance(node, str) else None
    dist.require(match is not None and int(match[1]) >= 24, 'Unsupported Node runtime')
    return report


def smoke(root, name, archive, version, revision, pin):
    """Reverify bytes before running only the approved CLI's version command."""
    arch = HOST_ARCH.get(platform.machine())
    dist.require(platform.system() == 'Linux' and arch is not None, 'Expected supported Linux architecture')
    with life.locked(root):
        record = life.approved_record(root, name, archive, version, revision, pin)
        launcher = root / record['name'] / 'bin/vibress'
        # Use a new empty private working directory, never an existing deployment.
        # The approved code and local runtime/environment are trusted; not a sandbox.
        with tempfile.TemporaryDirectory(prefix='.smoke-', dir=root) as cwd:
            try:
                result = subprocess.run([str(launcher), 'version', '--json', '--dir', cwd],
                                        cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                        timeout=15, check=False)
            except subprocess.TimeoutExpired as error:
                raise ValueError('CLI version probe timed out') from error
        dist.require(result.returncode == 0, 'CLI version probe failed')
        report = validate_report(result.stdout, version, arch)
        # Verify that the selected payload did not change during the probe.
        life.verify_record(root, record)
    return {'probe': 'version-only', 'revision': revision, 'archiveSha256': pin,
            'runtime': report, 'activated': False, 'productionCertified': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ('root', 'archive'):
        parser.add_argument('--' + flag, required=True, type=Path)
    for flag in ('staged-name', 'version', 'revision', 'approved-sha256'):
        parser.add_argument('--' + flag, required=True)
    args = parser.parse_args()
    try:
        report = smoke(args.root, args.staged_name, args.archive, args.version,
                       args.revision, args.approved_sha256)
        print(json.dumps(report, sort_keys=True))
    except (ValueError, OSError, RuntimeError, UnicodeError, RecursionError, dist.zipfile.BadZipFile) as error:
        # Do not print arbitrary subprocess output or paths from the archive.
        print(f'CLI smoke check failed ({type(error).__name__})', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
