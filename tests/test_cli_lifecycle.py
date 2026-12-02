import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

import test_cli_distribution as fixtures
import cli_lifecycle as life


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        fixture = fixtures.DistributionTests('test_reproducible_and_no_overwrite')
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.f = fixture
        self.pin = fixture.pack()
        self.first = fixture.prepare(self.pin)
        fixture.package['version'] = '1.3.0'
        fixture.write_package()
        fixture.git('add', '.')
        fixture.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'second version')
        self.second_rev = fixture.git('rev-parse', 'HEAD')
        self.second_archive = fixture.root / 'cli-second.zip'
        self.second_pin = fixtures.dist.build(fixture.core, '1.3.0', self.second_rev, self.second_archive)
        self.second = fixtures.dist.stage(self.second_archive, '1.3.0', self.second_rev, self.second_pin, fixture.parent)
        self.root = fixture.parent

    def choose(self, path):
        if path == self.second:
            return life.select(self.root, self.second_archive, '1.3.0', self.second_rev, self.second_pin, path.name)
        return life.select(self.root, self.f.archive, '1.2.0', self.f.rev, self.pin, path.name)

    def rollback(self, pin=None):
        previous = life.load(self.root)['previous']
        if previous is not None and previous['name'] == self.second.name:
            return life.select(self.root, self.second_archive, '1.3.0', self.second_rev, pin or self.second_pin, rollback=True)
        return life.select(self.root, self.f.archive, '1.2.0', self.f.rev, pin or self.pin, rollback=True)

    def test_switch_rollback_and_repeat(self):
        first = self.choose(self.first)
        self.assertEqual(first['active']['name'], self.first.name)
        self.assertIsNone(first['previous'])
        self.assertEqual(self.choose(self.first), first)
        second = self.choose(self.second)
        self.assertEqual(second['previous'], first['active'])
        self.assertEqual(second['active']['version'], '1.3.0')
        self.assertEqual(self.rollback()['active'], first['active'])
        self.assertEqual(self.rollback()['active'], second['active'])
        self.assertTrue(self.first.is_dir() and self.second.is_dir())

    def test_wrong_pin_keeps_selection(self):
        self.choose(self.first)
        self.choose(self.second)
        before = life.load(self.root)
        with self.assertRaisesRegex(ValueError, 'approved digest'):
            self.rollback('0'*64)
        self.assertEqual(life.load(self.root), before)

    def test_modified_payload_rejected(self):
        before = self.choose(self.first)
        (self.second/'dist/cli.js').write_text('changed')
        with self.assertRaisesRegex(ValueError, 'payload mismatch'):
            self.choose(self.second)
        self.assertEqual(life.load(self.root), before)

    def test_previous_tamper_blocks_rollback(self):
        self.choose(self.first)
        before = self.choose(self.second)
        (self.first/'dist/cli.js').write_text('changed')
        with self.assertRaisesRegex(ValueError, 'payload mismatch'):
            self.rollback()
        self.assertEqual(life.load(self.root), before)

    def test_symlink_and_path_escape(self):
        before = self.choose(self.first)
        (self.second/'dist/cli.js').unlink()
        (self.second/'dist/cli.js').symlink_to(self.first/'dist/cli.js')
        with self.assertRaisesRegex(ValueError, 'ownership or mode'):
            self.choose(self.second)
        with self.assertRaisesRegex(ValueError, 'directory name'):
            life.select(self.root, self.f.archive, '1.2.0', self.f.rev, self.pin, '../outside')
        self.assertEqual(life.load(self.root), before)

    def test_interrupted_replace_preserves_selection(self):
        before = self.choose(self.first)
        with patch.object(life.os, 'replace', side_effect=OSError('fixture interruption')):
            with self.assertRaisesRegex(OSError, 'fixture interruption'):
                self.choose(self.second)
        self.assertEqual(life.load(self.root), before)
        self.assertEqual(list(self.root.glob('.selection-*')), [])

    def test_missing_previous_and_invalid_state(self):
        self.choose(self.first)
        with self.assertRaisesRegex(ValueError, 'No previous'):
            self.rollback()
        (self.root/life.STATE).write_text('{"active":null,"previous":null}')
        with self.assertRaisesRegex(ValueError, 'Invalid lifecycle state'):
            self.choose(self.second)

    def test_state_permissions_and_symlink(self):
        self.choose(self.first)
        state = self.root/life.STATE
        state.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'state permissions'):
            self.choose(self.second)
        old = self.root/'saved.json'
        state.rename(old)
        state.symlink_to(old)
        with self.assertRaisesRegex(ValueError, 'state permissions'):
            self.choose(self.second)

    def test_concurrent_switches_keep_valid_state(self):
        script = str(Path(life.__file__))
        def command(path, archive, version, revision, pin):
            return [sys.executable, '-B', script, '--root', str(self.root), 'activate',
                    '--staged-name', path.name, '--archive', str(archive), '--version', version,
                    '--revision', revision, '--approved-sha256', pin]
        a = subprocess.Popen(command(self.first, self.f.archive, '1.2.0', self.f.rev, self.pin), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        b = subprocess.Popen(command(self.second, self.second_archive, '1.3.0', self.second_rev, self.second_pin), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        _, aerr = a.communicate(timeout=10)
        _, berr = b.communicate(timeout=10)
        self.assertEqual(a.returncode, 0, aerr)
        self.assertEqual(b.returncode, 0, berr)
        state = life.load(self.root)
        self.assertEqual({r['name'] for r in state.values()}, {self.first.name, self.second.name})
        for record in state.values():
            self.assertTrue(life.verify_record(self.root, record).is_file())

    def test_run_propagates_arguments_and_exit(self):
        self.choose(self.first)
        tools = self.f.root/'tools'
        tools.mkdir()
        node = tools/'node'
        node.write_text('#!/bin/bash\nif [[ "$1" == --version ]]; then echo v24.0.0; exit 0; fi\nprintf "%s\\n" "$@"; exit 7\n')
        node.chmod(0o700)
        script = Path(life.__file__)
        command = [sys.executable, '-B', str(script), '--root', str(self.root), 'run', '--', 'status', '--dir', '/site with spaces']
        env = dict(os.environ, PATH=f'{tools}:/usr/bin:/bin')
        r = subprocess.run(command, env=env, text=True, capture_output=True)
        self.assertEqual(r.returncode, 7, r.stderr)
        self.assertEqual(r.stdout.splitlines(), [str(self.first/'dist/cli.js'), 'status', '--dir', '/site with spaces'])
        (self.first/'dist/cli.js').write_text('changed')
        r = subprocess.run(command, env=env, text=True, capture_output=True)
        self.assertEqual(r.returncode, 1)
        self.assertIn('changed after selection', r.stderr)
        self.assertEqual(r.stdout, '')


if __name__ == '__main__':
    unittest.main()
