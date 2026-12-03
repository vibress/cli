"""Explicit smoke test of a verified CLI; no deployment operations or selection."""
import argparse
from pathlib import Path
import os
import platform
import re
import selectors
import signal
import subprocess
import sys
import tempfile
import time
import json

import cli_distribution as dist
import cli_lifecycle as life

HOST_ARCH = {'x86_64': 'x64', 'aarch64': 'arm64'}
MAX_REPORT = 4096
PROBE_TIMEOUT = 15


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


def probe(command, *, cwd, timeout=PROBE_TIMEOUT):
    """Bound captured stdout and use a single deadline for reading and exit."""
    # Keep only the trusted runtime search path. Do not inherit interpreter
    # injection variables, operator credentials, or the user's home directory.
    env = {'PATH': os.environ.get('PATH', os.defpath), 'HOME': cwd,
           'TMPDIR': cwd, 'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8'}
    deadline = time.monotonic() + timeout

    def remaining():
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise subprocess.TimeoutExpired(command, timeout)
        return seconds

    with subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          start_new_session=True) as child:
        try:
            output = bytearray()
            with selectors.DefaultSelector() as selector:
                selector.register(child.stdout, selectors.EVENT_READ)
                while True:
                    if not selector.select(remaining()):
                        raise subprocess.TimeoutExpired(command, timeout)
                    # Read at most one byte beyond the limit to distinguish
                    # exact-limit output from an oversized report.
                    chunk = os.read(child.stdout.fileno(), MAX_REPORT + 1 - len(output))
                    if not chunk:
                        break
                    output.extend(chunk)
                    dist.require(len(output) <= MAX_REPORT, 'Oversized CLI version output')
            code = child.wait(timeout=remaining())
            return subprocess.CompletedProcess(command, code, bytes(output))
        except BaseException:
            # The unreaped child owns this new process group. Terminate the
            # probe and any ordinary descendants on timeout/error. Not a sandbox.
            if child.returncode is None:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            raise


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
                result = probe([str(launcher), 'version', '--json', '--dir', cwd],
                               cwd=cwd, timeout=PROBE_TIMEOUT)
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
