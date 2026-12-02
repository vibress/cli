import json
import os
import shutil
import sys
import tempfile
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
        with patch.object(smoke, 'probe', return_value=self.result()) as run:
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
        with patch.object(smoke, 'probe') as run:
            with self.assertRaisesRegex(ValueError, 'approved digest'):
                self.check('0'*64)
        run.assert_not_called()

    def test_tampered_stage_never_executes(self):
        (self.stage/'dist/cli.js').write_text('changed')
        with patch.object(smoke, 'probe') as run:
            with self.assertRaisesRegex(ValueError, 'payload mismatch'):
                self.check()
        run.assert_not_called()

    def test_silent_exit_is_failure(self):
        with patch.object(smoke, 'probe', return_value=self.result(b'')):
            with self.assertRaisesRegex(ValueError, 'Missing or oversized'):
                self.check()
        self.assertFalse((self.root/life.STATE).exists())

    def test_nonzero_exit_is_failure(self):
        with patch.object(smoke, 'probe', return_value=self.result(code=7)):
            with self.assertRaisesRegex(ValueError, 'probe failed'):
                self.check()

    def test_timeout_cleans_workdir(self):
        with patch.object(smoke, 'probe', side_effect=subprocess.TimeoutExpired([], 15)):
            with self.assertRaisesRegex(ValueError, 'timed out'):
                self.check()
        self.assertEqual(list(self.root.glob('.smoke-*')), [])

    def test_wrong_version_runtime_or_architecture(self):
        for field, value in (('version','1.3.0'), ('arch','arm64'), ('platform','darwin'),
                             ('node','v22.0.0'), ('node','v24.0.0-rc.1'), ('node',None)):
            with self.subTest(field=field, value=value):
                raw = json.dumps({**self.report, field:value}).encode()
                with patch.object(smoke, 'probe', return_value=self.result(raw)):
                    with self.assertRaises(ValueError):
                        self.check()

    def test_arm64_runtime(self):
        with patch.object(smoke.platform, 'machine', return_value='aarch64'):
            self.report['arch']='arm64'
            with patch.object(smoke, 'probe', return_value=self.result()):
                self.assertEqual(self.check()['runtime']['arch'], 'arm64')

    def test_unsupported_host_never_executes(self):
        with patch.object(smoke.platform, 'system', return_value='Darwin'), patch.object(smoke, 'probe') as run:
            with self.assertRaisesRegex(ValueError, 'supported Linux'):
                self.check()
        run.assert_not_called()

    def test_invalid_json_and_oversized_report(self):
        for raw in (b'not-json', b'{"version":"1.2.0","version":"1.2.0"}', b'x'*(smoke.MAX_REPORT+1)):
            with self.subTest(raw=raw[:40]), patch.object(smoke, 'probe', return_value=self.result(raw)):
                with self.assertRaises(ValueError):
                    self.check()

    def test_real_node_fixture_on_spaced_path(self):
        node = shutil.which('node')
        if not node or int(subprocess.check_output([node, '--version'], text=True).strip().split('.')[0][1:]) < 24:
            self.skipTest('Node 24+ required for actual launcher fixture')
        (self.f.modules/'cli.js').write_text(
            "console.log(JSON.stringify({version:'1.2.0',node:process.version,platform:process.platform,arch:process.arch}));\n"
        )
        archive = self.f.root/'runtime-fixture.zip'
        pin = fixtures.dist.build(self.f.core, '1.2.0', self.f.rev, archive)
        stage = fixtures.dist.stage(archive, '1.2.0', self.f.rev, pin, self.root)
        # The surrounding tests simulate architecture; this fixture uses the real host.
        with patch.object(smoke.platform, 'machine', return_value=os.uname().machine):
            report = smoke.smoke(self.root, stage.name, archive, '1.2.0', self.f.rev, pin)
        self.assertEqual(report['runtime']['version'], '1.2.0')
        self.assertFalse(report['activated'])
        self.assertFalse((self.root/life.STATE).exists())

    def test_detect_change_after_probe(self):
        def run(*args, **kwargs):
            (self.stage/'dist/cli.js').write_text('changed')
            return self.result()
        with patch.object(smoke, 'probe', side_effect=run):
            with self.assertRaisesRegex(ValueError, 'changed after selection'):
                self.check()


class ProbeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.cwd = tmp.name

    def call(self, code, timeout=5):
        return smoke.probe([sys.executable, '-I', '-c', code], cwd=self.cwd, timeout=timeout)

    def test_exact_output_limit(self):
        result = self.call("import sys; sys.stdout.buffer.write(b'x'*4096)")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'x'*4096)

    def test_oversized_output_rejected_while_running(self):
        with self.assertRaisesRegex(ValueError, 'Oversized'):
            self.call("import os,time; os.write(1,b'x'*4097); time.sleep(60)")

    def test_timeout_with_open_stdout(self):
        with self.assertRaises(subprocess.TimeoutExpired):
            self.call("import time; time.sleep(60)", timeout=0.2)

    def test_timeout_after_stdout_closed(self):
        with self.assertRaises(subprocess.TimeoutExpired):
            self.call("import os,time; os.close(1); time.sleep(60)", timeout=0.2)

    def test_timeout_when_descendant_holds_stdout(self):
        with self.assertRaises(subprocess.TimeoutExpired):
            self.call("import subprocess,sys; subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)'])", timeout=0.3)

    def test_minimal_environment_and_closed_stdin(self):
        inherited = {'NODE_OPTIONS': '--invalid-fixture', 'LD_PRELOAD': '/not-a-library',
                     'BASH_ENV': '/not-a-script', 'AWS_SECRET_ACCESS_KEY': 'fixture-secret'}
        with patch.dict(os.environ, inherited):
            result = self.call("import os,sys,json; print(json.dumps({'env':dict(os.environ),'stdin':sys.stdin.read()}))")
        report = json.loads(result.stdout)
        self.assertEqual(report['stdin'], '')
        for name in inherited:
            self.assertNotIn(name, report['env'])
        self.assertEqual(report['env']['HOME'], self.cwd)
        self.assertEqual(report['env']['TMPDIR'], self.cwd)
        self.assertEqual(report['env']['PATH'], os.environ.get('PATH', os.defpath))

    def test_exit_status_preserved(self):
        result = self.call("import sys; print('fixture'); sys.exit(7)")
        self.assertEqual(result.returncode, 7)
        self.assertEqual(result.stdout, b'fixture\n')


if __name__ == '__main__':
    unittest.main()
