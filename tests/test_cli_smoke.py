import json
import subprocess
import unittest
from unittest.mock import patch

import test_cli_distribution as fixtures
import cli_smoke as smoke
import cli_lifecycle as life


class SmokeTests(unittest.TestCase):
    def setUp(self):
        self.f = fixtures.DistributionTests('test_reproducible_and_no_overwrite')
        self.f.setUp()
        self.addCleanup(self.f.doCleanups)
        self.pin = self.f.pack()
        self.stage = self.f.prepare(self.pin)
        self.root = self.f.parent
        self.machine = patch.object(smoke.platform, 'machine', return_value='x86_64')
        self.system = patch.object(smoke.platform, 'system', return_value='Linux')
        self.machine.start()
        self.system.start()
        self.addCleanup(self.machine.stop)
        self.addCleanup(self.system.stop)
        self.report = dict(version='1.2.0', node='v24.22.3', platform='linux', arch='x64')

    def check(self, pin=None):
        return smoke.smoke(self.root, self.stage.name, self.f.archive, '1.2.0', self.f.rev, pin or self.pin)

    def result(self, raw=None, code=0):
        return subprocess.CompletedProcess([], code, json.dumps(self.report).encode() if raw is None else raw)

    def test_verified_probe_only_and_no_selection(self):
        with patch.object(smoke.subprocess, 'run', return_value=self.result()) as run:
            report = self.check()
        args = run.call_args.args[0]
        self.assertEqual(args[:4], [str(self.stage/'bin/vibress'), 'version', '--json', '--dir'])
        self.assertEqual(run.call_args.kwargs['cwd'], args[4])
        self.assertEqual(run.call_args.kwargs['timeout'], 15)
        self.assertFalse(report['activated'])
        self.assertFalse(report['productionCertified'])
        self.assertEqual(report['runtime'], self.report)
        self.assertFalse((self.root/life.STATE).exists())
        self.assertEqual(list(self.root.glob('.smoke-*')), [])

    def test_wrong_pin_never_executes(self):
        with patch.object(smoke.subprocess, 'run') as run:
            with self.assertRaisesRegex(ValueError, 'approved digest'):
                self.check('0'*64)
        run.assert_not_called()

    def test_tampered_stage_never_executes(self):
        (self.stage/'dist/cli.js').write_text('changed')
        with patch.object(smoke.subprocess, 'run') as run:
            with self.assertRaisesRegex(ValueError, 'payload mismatch'):
                self.check()
        run.assert_not_called()

    def test_silent_exit_is_failure(self):
        with patch.object(smoke.subprocess, 'run', return_value=self.result(b'')):
            with self.assertRaisesRegex(ValueError, 'Missing or oversized'):
                self.check()
        self.assertFalse((self.root/life.STATE).exists())

    def test_nonzero_exit_is_failure(self):
        with patch.object(smoke.subprocess, 'run', return_value=self.result(code=7)):
            with self.assertRaisesRegex(ValueError, 'probe failed'):
                self.check()

    def test_timeout_cleans_workdir(self):
        with patch.object(smoke.subprocess, 'run', side_effect=subprocess.TimeoutExpired([], 15)):
            with self.assertRaisesRegex(ValueError, 'timed out'):
                self.check()
        self.assertEqual(list(self.root.glob('.smoke-*')), [])

    def test_wrong_version_runtime_or_architecture(self):
        for field, value in (('version','1.3.0'), ('arch','arm64'), ('platform','darwin'),
                             ('node','v22.0.0'), ('node','v24.0.0-rc.1'), ('node',None)):
            with self.subTest(field=field, value=value):
                raw = json.dumps({**self.report, field:value}).encode()
                with patch.object(smoke.subprocess, 'run', return_value=self.result(raw)):
                    with self.assertRaises(ValueError):
                        self.check()

    def test_arm64_runtime(self):
        with patch.object(smoke.platform, 'machine', return_value='aarch64'):
            self.report['arch']='arm64'
            with patch.object(smoke.subprocess, 'run', return_value=self.result()):
                self.assertEqual(self.check()['runtime']['arch'], 'arm64')

    def test_unsupported_host_never_executes(self):
        with patch.object(smoke.platform, 'system', return_value='Darwin'), patch.object(smoke.subprocess, 'run') as run:
            with self.assertRaisesRegex(ValueError, 'supported Linux'):
                self.check()
        run.assert_not_called()

    def test_invalid_json_and_oversized_report(self):
        for raw in (b'not-json', b'{"version":"1.2.0","version":"1.2.0"}', b'x'*(smoke.MAX_REPORT+1)):
            with self.subTest(raw=raw[:40]), patch.object(smoke.subprocess, 'run', return_value=self.result(raw)):
                with self.assertRaises(ValueError):
                    self.check()

    def test_detect_change_after_probe(self):
        def run(*args, **kwargs):
            (self.stage/'dist/cli.js').write_text('changed')
            return self.result()
        with patch.object(smoke.subprocess, 'run', side_effect=run):
            with self.assertRaisesRegex(ValueError, 'changed after selection'):
                self.check()


if __name__ == '__main__':
    unittest.main()
