import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

SCRIPTS_DIR = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location('package_cli', SCRIPTS_DIR / 'package-cli.py')
MOD = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MOD)

sys.path.insert(0, str(SCRIPTS_DIR))
import cli_distribution as dist_mod


class PackageCliTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.repo = self.root / 'repo'
        dist = self.repo / 'packages' / 'cli' / 'dist'
        dist.mkdir(parents=True)
        (self.repo / 'LICENSE').write_text('MIT\n', encoding='utf-8')
        (self.repo / 'packages' / 'cli' / 'package.json').write_text(json.dumps({
            'name': '@vibress/cli',
            'version': '1.2.0',
            'type': 'module',
            'bin': {'vibress': './dist/cli.js'},
        }), encoding='utf-8')
        for name in MOD.MODULES:
            (dist / name).write_text(f'// {name}\n', encoding='utf-8')

    def test_deterministic_zip_stored_archive_and_core_signing_authority(self):
        rev = 'a' * 40
        out1 = self.root / 'cli-1.zip'
        out2 = self.root / 'cli-2.zip'
        d1 = MOD.package_cli(self.repo, '1.2.0', rev, out1)
        d2 = MOD.package_cli(self.repo, '1.2.0', rev, out2)
        self.assertEqual(d1, d2)
        self.assertEqual(out1.read_bytes(), out2.read_bytes())

        with zipfile.ZipFile(out1) as zf:
            names = [i.filename for i in zf.infolist()]
            self.assertEqual(
                names,
                ['LICENSE', 'dist/cli.js', 'dist/doctor.js', 'dist/i18n.js', 'dist/lock.js', 'manifest.json', 'package.json'],
            )
            for info in zf.infolist():
                self.assertEqual(info.compress_type, zipfile.ZIP_STORED)
            manifest = json.loads(zf.read('manifest.json'))
            self.assertEqual(manifest['schemaVersion'], 1)
            self.assertEqual(manifest['repository'], 'vibress/vibress')
            self.assertEqual(manifest['entrypoint'], 'dist/cli.js')
            self.assertEqual(manifest['version'], '1.2.0')
            self.assertEqual(manifest['revision'], rev)
            self.assertEqual(
                set(manifest['files']),
                {'LICENSE', 'package.json', 'dist/cli.js', 'dist/doctor.js', 'dist/i18n.js', 'dist/lock.js'},
            )

        verified = dist_mod.verify(out1.read_bytes(), '1.2.0', rev, d1)
        self.assertEqual(set(verified), {'LICENSE', 'package.json', 'dist/cli.js', 'dist/doctor.js', 'dist/i18n.js', 'dist/lock.js'})

    def test_standalone_repo_license_proposed_fallback(self):
        (self.repo / 'LICENSE').unlink()
        (self.repo / 'LICENSE.proposed').write_text('MIT Proposed\n', encoding='utf-8')
        rev = 'b' * 40
        out = self.root / 'standalone.zip'
        digest = MOD.package_cli(self.repo, '1.2.0', rev, out)
        verified = dist_mod.verify(out.read_bytes(), '1.2.0', rev, digest)
        self.assertEqual(verified['LICENSE'], b'MIT Proposed\n')

    def test_rejects_unexpected_module_or_runtime_dependency(self):
        dist = self.repo / 'packages' / 'cli' / 'dist'
        (dist / 'extra.js').write_text('// extra\n', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'Unexpected compiled JS inventory'):
            MOD.package_cli(self.repo, '1.2.0', 'a' * 40, self.root / 'bad1.zip')
        (dist / 'extra.js').unlink()

        (self.repo / 'packages' / 'cli' / 'package.json').write_text(json.dumps({
            'name': '@vibress/cli',
            'version': '1.2.0',
            'type': 'module',
            'bin': {'vibress': './dist/cli.js'},
            'dependencies': {'evil': '1.0.0'},
        }), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'Unexpected runtime dependency field'):
            MOD.package_cli(self.repo, '1.2.0', 'a' * 40, self.root / 'bad2.zip')


if __name__ == '__main__':
    unittest.main()
