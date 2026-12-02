import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import warnings
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import cli_distribution as dist

VERSION = '1.2.0'


class DistributionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.core = self.root / 'core'
        self.core.mkdir()
        self.pkg = self.core / 'packages/cli'
        self.modules = self.pkg / 'dist'
        self.modules.mkdir(parents=True)
        (self.core / '.gitignore').write_text('dist/\n')
        (self.core / 'LICENSE').write_text('fixture license, not a Core release')
        self.package = {'name': '@vibress/cli', 'version': VERSION, 'private': True,
                        'type': 'module', 'bin': {'vibress': './dist/cli.js'}}
        self.write_package()
        for name in dist.MODULES:
            (self.modules / name).write_text('export {};\n')
        (self.modules / 'cli.js').write_text('console.log(JSON.stringify(process.argv.slice(2))); process.exitCode=7;\n')
        self.git('init', '-q')
        self.git('add', '.')
        self.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
        self.rev = self.git('rev-parse', 'HEAD')
        self.archive = self.root / 'cli.zip'
        self.parent = self.root / 'private staging'
        self.parent.mkdir(mode=0o700)

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.core), *args], text=True).strip()

    def write_package(self):
        (self.pkg / 'package.json').write_text(json.dumps(self.package))

    def pack(self):
        return dist.build(self.core, VERSION, self.rev, self.archive)

    def prepare(self, pin, revision=None):
        return dist.stage(self.archive, VERSION, revision or self.rev, pin, self.parent)

    def mutate(self, change):
        with zipfile.ZipFile(self.archive) as z:
            entries = [(info, z.read(info)) for info in z.infolist()]
        with warnings.catch_warnings(), zipfile.ZipFile(self.archive, 'w') as z:
            warnings.simplefilter('ignore', UserWarning)
            for info, data in change(entries):
                z.writestr(info, data)
        return hashlib.sha256(self.archive.read_bytes()).hexdigest()

    def assert_reject(self, pin, reason, revision=None):
        with self.assertRaisesRegex(ValueError, reason):
            self.prepare(pin, revision)
        self.assertEqual(list(self.parent.iterdir()), [])

    def test_reproducible_and_no_overwrite(self):
        pin = self.pack()
        other = self.root / 'second.zip'
        self.assertEqual(dist.build(self.core, VERSION, self.rev, other), pin)
        self.assertEqual(other.read_bytes(), self.archive.read_bytes())
        with self.assertRaises(FileExistsError):
            self.pack()
        self.assertEqual(hashlib.sha256(self.archive.read_bytes()).hexdigest(), pin)

    def test_exact_stage_contents_and_permissions(self):
        pin = self.pack()
        path = self.prepare(pin)
        self.assertEqual(path.parent, self.parent)
        self.assertEqual(path.stat().st_mode & 0o777, 0o700)
        files = {str(p.relative_to(path)) for p in path.rglob('*') if p.is_file()}
        self.assertEqual(files, set(dist.PAYLOAD) | {'receipt.json', 'bin/vibress'})
        self.assertEqual((path/'bin/vibress').stat().st_mode & 0o777, 0o700)
        self.assertEqual((path/'dist/cli.js').stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads((path/'receipt.json').read_text())['archiveSha256'], pin)

    def test_wrong_source_revision(self):
        with self.assertRaisesRegex(ValueError, 'revision mismatch'):
            dist.build(self.core, VERSION, '0'*40, self.archive)

    def test_dirty_checkout(self):
        (self.core/'LICENSE').write_text('dirty')
        with self.assertRaisesRegex(ValueError, 'must be clean'):
            self.pack()

    def test_unexpected_runtime_module(self):
        (self.modules/'extra.js').write_text('export {};')
        with self.assertRaisesRegex(ValueError, 'inventory'):
            self.pack()

    def test_symlink_runtime_module(self):
        (self.modules/'cli.js').unlink()
        (self.modules/'cli.js').symlink_to(self.core/'LICENSE')
        with self.assertRaises(OSError):
            self.pack()

    def test_runtime_dependency_change(self):
        self.package['dependencies'] = {'example': '1.0.0'}
        self.write_package()
        self.git('add', '.')
        self.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'dependency')
        self.rev = self.git('rev-parse', 'HEAD')
        with self.assertRaisesRegex(ValueError, 'dependency contract'):
            self.pack()

    def test_tampered_digest(self):
        pin = self.pack()
        self.archive.write_bytes(self.archive.read_bytes() + b'changed')
        self.assert_reject(pin, 'approved digest')

    def test_revision_binding(self):
        self.assert_reject(self.pack(), 'identity mismatch', '0'*40)

    def test_traversal_even_with_matching_pin(self):
        self.pack()
        pin = self.mutate(lambda e: e + [(zipfile.ZipInfo('../outside'), b'x')])
        self.assert_reject(pin, 'archive entry')
        self.assertFalse((self.root/'outside').exists())

    def test_duplicate_entries(self):
        self.pack()
        self.assert_reject(self.mutate(lambda e: e + [e[0]]), 'archive entry')

    def test_missing_entry(self):
        self.pack()
        self.assert_reject(self.mutate(lambda e: e[1:]), 'archive entry')

    def test_symlink_archive_entry(self):
        self.pack()
        def change(entries):
            for info, data in entries:
                if info.filename == 'dist/cli.js':
                    info.external_attr = (stat.S_IFLNK | 0o777) << 16
                yield info, data
        self.assert_reject(self.mutate(change), 'Non-regular')

    def test_oversized_archive_member(self):
        self.pack()
        self.assert_reject(self.mutate(lambda e: [(i,b'x'*(dist.MAX_FILE+1) if i.filename=='LICENSE' else d) for i,d in e]), 'size')

    def test_manifest_content_hash_mismatch(self):
        self.pack()
        self.assert_reject(self.mutate(lambda e: [(i,b'changed' if i.filename=='dist/cli.js' else d) for i,d in e]), 'identity mismatch')

    def test_duplicate_json_fields(self):
        self.pack()
        self.assert_reject(self.mutate(lambda e: [(i,b'{"schemaVersion":1,"schemaVersion":1}' if i.filename=='manifest.json' else d) for i,d in e]), 'Duplicate JSON')

    def test_nonprivate_parent(self):
        pin = self.pack()
        self.parent.chmod(0o755)
        self.assert_reject(pin, 'private directory')

    def test_repeat_stage_preserves_existing(self):
        pin = self.pack()
        a = self.prepare(pin)
        b = self.prepare(pin)
        self.assertNotEqual(a,b)
        self.assertTrue((a/'bin/vibress').is_file())

    def test_launcher_argument_forwarding_and_exit(self):
        path = self.prepare(self.pack())
        tools = self.root/'fake tools'
        tools.mkdir()
        node = tools/'node'
        node.write_text('#!/bin/bash\nif [[ "$1" == --version ]]; then echo v24.0.0; exit 0; fi\nprintf "%s\\n" "$@"; exit 7\n')
        node.chmod(0o700)
        result = subprocess.run(['/bin/bash', str(path/'bin/vibress'), 'status', '--dir', '/site with spaces'],
                                env=dict(os.environ, PATH=str(tools)), text=True, capture_output=True)
        self.assertEqual(result.returncode, 7, result.stderr)
        self.assertEqual(result.stdout.splitlines(), [str(path/'dist/cli.js'), 'status','--dir','/site with spaces'])

    def test_launcher_rejects_old_node_and_symlink(self):
        path = self.prepare(self.pack())
        tools = self.root/'tools'
        tools.mkdir()
        node = tools/'node'
        node.write_text('#!/bin/bash\necho v22.16.0\n')
        node.chmod(0o700)
        args = ['/bin/bash',str(path/'bin/vibress'),'version']
        env = dict(os.environ,PATH=str(tools))
        self.assertEqual(subprocess.run(args,env=env,capture_output=True).returncode,4)
        symlink=self.root/'vibress'; symlink.symlink_to(path/'bin/vibress')
        self.assertEqual(subprocess.run(['/bin/bash',str(symlink),'version'],env=env,capture_output=True).returncode,4)

    def test_archive_symlink_rejected(self):
        pin = self.pack()
        link = self.root/'archive-link.zip'
        link.symlink_to(self.archive)
        with self.assertRaises(OSError):
            dist.stage(link, VERSION, self.rev, pin, self.parent)
        self.assertEqual(list(self.parent.iterdir()), [])

    def test_stage_failure_cleans_only_new_directory(self):
        pin = self.pack()
        old = self.parent/'existing-version'
        old.mkdir()
        (old/'keep').write_text('keep')
        original = os.open
        def fail_write(path, flags, *args, **kwargs):
            if flags & os.O_WRONLY and Path(path).name == 'cli.js':
                raise OSError('fixture write failure')
            return original(path, flags, *args, **kwargs)
        with patch.object(dist.os, 'open', side_effect=fail_write):
            with self.assertRaisesRegex(OSError, 'fixture write failure'):
                self.prepare(pin)
        self.assertEqual(list(self.parent.iterdir()), [old])
        self.assertEqual((old/'keep').read_text(), 'keep')

    def test_compressed_archive_rejected(self):
        self.pack()
        def change(entries):
            for info, data in entries:
                if info.filename == 'dist/cli.js':
                    info.compress_type = zipfile.ZIP_DEFLATED
                yield info, data
        self.assert_reject(self.mutate(change), 'encoding or size')

    def test_real_node_fixture_if_supported(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('Node.js unavailable')
        major=int(subprocess.check_output([node,'--version'],text=True).lstrip('v').split('.')[0])
        if major < 24:
            self.skipTest('Node.js 24+ unavailable')
        path=self.prepare(self.pack())
        r=subprocess.run([str(path/'bin/vibress'),'status','--dir','/site with spaces'],capture_output=True,text=True)
        self.assertEqual(r.returncode,7,r.stderr)
        self.assertEqual(json.loads(r.stdout),['status','--dir','/site with spaces'])


if __name__ == '__main__':
    unittest.main()
