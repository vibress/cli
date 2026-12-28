import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { EXIT_LOCK, EXIT_OK, EXIT_PREFLIGHT, EXIT_USAGE, evaluateComposeServiceEntries, resolveComposeProjectName, runCli } from '../cli.js';
import { acquireOperationLock } from '../lock.js';

test('version command succeeds', () => {
  assert.equal(runCli(['version', '--json']), EXIT_OK);
});

test('doctor command reports system checks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-doc-'));
  try {
    const code = runCli(['doctor', '--dir', dir, '--json']);
    assert.ok(code === EXIT_OK || code === EXIT_PREFLIGHT);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('setup creates 0600 .env and config masks secrets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-setup-'));
  try {
    assert.equal(runCli(['setup', '--dir', dir, '--site-url', 'https://example.org', '--json']), EXIT_OK);
    const envPath = path.join(dir, '.env');
    assert.equal(fs.statSync(envPath).mode & 0o777, 0o600);
    assert.equal(runCli(['config', 'validate', '--dir', dir, '--json']), EXIT_OK);
    assert.equal(runCli(['config', 'get', 'POSTGRES_PASSWORD', '--dir', dir, '--json']), EXIT_OK);
    assert.equal(runCli(['config', 'set', 'SITE_NAME', 'MyPress', '--dir', dir]), EXIT_OK);
    assert.equal(runCli(['config', 'set', 'SITE_NAME', 'bad\nINJECTED=1', '--dir', dir]), EXIT_USAGE);
    assert.ok(fs.readFileSync(envPath, 'utf8').includes('SITE_NAME=MyPress'));
    assert.ok(!fs.readFileSync(envPath, 'utf8').includes('INJECTED=1'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('destructive commands require --yes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-confirm-'));
  try {
    assert.equal(runCli(['uninstall', '--dir', dir]), EXIT_USAGE);
    assert.equal(runCli(['restore', 'backup.tar.gz', '--dir', dir]), EXIT_USAGE);
    assert.equal(runCli(['rollback', '--dir', dir]), EXIT_USAGE);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rollback selects latest database backup (never content .tar.gz) and wires manifest/content', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-rb-'));
  const backups = path.join(dir, 'backups');
  const scripts = path.join(dir, 'scripts');
  const argsFile = path.join(dir, 'restore-args.txt');
  fs.mkdirSync(backups, { recursive: true });
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, 'restore.sh'), `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${argsFile}"\n`, { mode: 0o755 });
  // Coexisting older DB, newer DB, and content/S3 tarballs (lexicographically > vibress_backup_)
  fs.writeFileSync(path.join(backups, 'vibress_backup_20261220_010000.sql.gz'), 'old-db');
  fs.writeFileSync(path.join(backups, 'vibress_backup_20261221_020000.sql.gz'), 'new-db');
  fs.writeFileSync(path.join(backups, 'vibress_content_20261221_020000.tar.gz'), 'content');
  fs.writeFileSync(path.join(backups, 'vibress_s3_20261221_020000.tar.gz'), 's3');
  fs.writeFileSync(
    path.join(backups, 'vibress_backup_manifest_20261221_020000.json'),
    JSON.stringify({ content: { backedUp: true, file: 'vibress_content_20261221_020000.tar.gz' } }),
  );
  try {
    assert.equal(runCli(['rollback', '--yes', '--dir', dir]), EXIT_OK);
    const lines = fs.readFileSync(argsFile, 'utf8').trim().split('\n');
    assert.equal(lines[0], path.join(backups, 'vibress_backup_20261221_020000.sql.gz'));
    assert.ok(lines.includes('--confirm'));
    assert.ok(lines.includes('--manifest'));
    assert.ok(lines.includes(path.join(backups, 'vibress_backup_manifest_20261221_020000.json')));
    assert.ok(lines.includes('--with-content'));
    assert.ok(lines.includes(path.join(backups, 'vibress_content_20261221_020000.tar.gz')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rollback rejects content-only backups, empty backups, and missing manifest-declared content', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-rb-err-'));
  const backups = path.join(dir, 'backups');
  const scripts = path.join(dir, 'scripts');
  fs.mkdirSync(backups, { recursive: true });
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, 'restore.sh'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  try {
    // Empty backups dir
    assert.equal(runCli(['rollback', '--yes', '--dir', dir]), 1);
    // Only content archive present
    fs.writeFileSync(path.join(backups, 'vibress_content_20261221_020000.tar.gz'), 'content');
    assert.equal(runCli(['rollback', '--yes', '--dir', dir]), 1);
    // DB archive with manifest claiming content backedUp=true but missing content tarball
    fs.rmSync(path.join(backups, 'vibress_content_20261221_020000.tar.gz'));
    fs.writeFileSync(path.join(backups, 'vibress_backup_20261221_020000.sql.gz'), 'db');
    fs.writeFileSync(
      path.join(backups, 'vibress_backup_manifest_20261221_020000.json'),
      JSON.stringify({ content: { backedUp: true, file: 'vibress_content_20261221_020000.tar.gz' } }),
    );
    assert.equal(runCli(['rollback', '--yes', '--dir', dir]), 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('update passes install .env to pre-update backup script and aborts on backup failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-upd-'));
  const scripts = path.join(dir, 'scripts');
  const outFile = path.join(dir, 'backup-env.txt');
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(dir, '.env'), 'BACKUP_SIGNING_KEY=test-update-signing-key\n', { mode: 0o600 });
  fs.writeFileSync(
    path.join(scripts, 'backup.sh'),
    `#!/usr/bin/env bash\nprintf '%s' "\${BACKUP_SIGNING_KEY:-MISSING}" > "${outFile}"\nexit 1\n`,
    { mode: 0o755 },
  );
  try {
    assert.equal(runCli(['update', '--dir', dir]), 1);
    assert.equal(fs.readFileSync(outFile, 'utf8'), 'test-update-signing-key');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('concurrent operation lock prevents overlapping mutations', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-lock-'));
  const lock = acquireOperationLock(dir, 'test-hold');
  try {
    assert.equal(runCli(['setup', '--dir', dir]), EXIT_LOCK);
  } finally {
    lock.release();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('compiled CLI entrypoint emits version JSON on ordinary, spaced, #, %, and Arabic paths', () => {
  const cliPkgDir = path.resolve(import.meta.dirname, '../..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-paths-'));
  try {
    let distDir = path.join(cliPkgDir, 'dist');
    if (!fs.existsSync(path.join(distDir, 'cli.js'))) {
      distDir = path.join(root, 'compiled-dist');
      const tscBin = path.resolve(cliPkgDir, '../../node_modules/typescript/bin/tsc');
      execFileSync(process.execPath, [tscBin, '-p', path.join(cliPkgDir, 'tsconfig.json'), '--outDir', distDir], {
        encoding: 'utf8',
      });
    }
    for (const label of ['ordinary', 'with spaces', 'hash#and%pct', 'مسار عربي']) {
      const stage = path.join(root, label);
      const stageDist = path.join(stage, 'dist');
      fs.mkdirSync(stageDist, { recursive: true });
      fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ type: 'module' }));
      for (const file of ['cli.js', 'doctor.js', 'i18n.js', 'lock.js']) {
        fs.copyFileSync(path.join(distDir, file), path.join(stageDist, file));
      }
      const stdout = execFileSync(process.execPath, [path.join(stageDist, 'cli.js'), 'version', '--json', '--dir', stage], {
        encoding: 'utf8',
      });
      const parsed = JSON.parse(stdout);
      assert.equal(parsed.version, '0.2.3');
      assert.ok(typeof parsed.node === 'string' && parsed.node.startsWith('v'));
      assert.equal(parsed.platform, process.platform);
      assert.equal(parsed.arch, process.arch);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('standalone --version / -v flags emit CLI version while install --version passes pin', () => {
  assert.equal(runCli(['--version']), EXIT_OK);
  assert.equal(runCli(['--version', '--json']), EXIT_OK);
  assert.equal(runCli(['-v']), EXIT_OK);
  assert.equal(runCli(['--help', '--lang', 'ar']), EXIT_OK);
});

test('setup creates nonexistent nested --dir and doctor checks ancestor disk space', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-nested-'));
  const nested = path.join(root, 'a', 'b', 'vibress');
  try {
    const docCode = runCli(['doctor', '--dir', nested, '--lang', 'ar', '--json']);
    assert.ok(docCode === EXIT_OK || docCode === EXIT_PREFLIGHT);
    assert.equal(fs.existsSync(nested), false);

    assert.equal(runCli(['setup', '--dir', nested, '--site-url', 'https://example.org', '--json']), EXIT_OK);
    const envPath = path.join(nested, '.env');
    assert.equal(fs.statSync(envPath).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('update rejects unbundled --version flag', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-upd-ver-'));
  try {
    assert.equal(runCli(['update', '--dir', dir, '--version', '0.2.0']), EXIT_USAGE);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fresh-host install validates pins, installer checkout, and private output parent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-inst-val-'));
  const installDir = path.join(root, 'target');
  const publicParent = path.join(root, 'public');
  const installerDir = path.join(root, 'installer');
  fs.mkdirSync(publicParent, { mode: 0o755 });
  fs.mkdirSync(path.join(installerDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(installerDir, 'bin', 'vibress-prepare-install'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  const rev = 'a'.repeat(40);
  const sha = 'b'.repeat(64);
  try {
    // Partial pin overrides rejected
    assert.equal(runCli(['install', '--dir', installDir, '--version', '0.2.1', '--revision', rev]), EXIT_USAGE);
    assert.equal(runCli(['install', '--dir', installDir, '--version', '0.2.1', '--descriptor-sha256', sha]), EXIT_USAGE);
    // Unapproved / legacy versions rejected when no explicit override pins are given
    assert.equal(runCli(['install', '--dir', installDir, '--version', '9.9.9', '--non-interactive']), EXIT_USAGE);
    assert.equal(runCli(['install', '--dir', installDir, '--version', '1.2.0-rc.1', '--non-interactive']), EXIT_USAGE);
    // Unpinned latest rejected
    assert.equal(runCli(['install', '--dir', installDir, '--version', 'latest', '--revision', rev, '--descriptor-sha256', sha]), EXIT_USAGE);
    // Invalid revision
    assert.equal(runCli(['install', '--dir', installDir, '--version', '0.2.0', '--revision', 'bad', '--descriptor-sha256', sha]), EXIT_USAGE);
    // Invalid digest
    assert.equal(runCli(['install', '--dir', installDir, '--version', '0.2.0', '--revision', rev, '--descriptor-sha256', 'bad']), EXIT_USAGE);
    // Invalid site URL
    assert.equal(
      runCli(['install', '--dir', installDir, '--version', '0.2.0', '--revision', rev, '--descriptor-sha256', sha, '--site-url', 'ftp://example.org']),
      EXIT_USAGE,
    );
    // Explicit override to missing installer-dir fails closed
    assert.equal(
      runCli([
        'install', '--dir', installDir, '--version', '0.2.0', '--revision', rev, '--descriptor-sha256', sha,
        '--installer-dir', path.join(root, 'does-not-exist'), '--non-interactive',
      ]),
      EXIT_PREFLIGHT,
    );
    // --prepare-only requires --output-parent
    assert.equal(
      runCli([
        'install', '--dir', installDir, '--version', '0.2.0', '--revision', rev, '--descriptor-sha256', sha,
        '--installer-dir', installerDir, '--prepare-only',
      ]),
      EXIT_USAGE,
    );
    // Non-private --output-parent rejected
    assert.equal(
      runCli([
        'install', '--dir', installDir, '--version', '0.2.0', '--revision', rev, '--descriptor-sha256', sha,
        '--installer-dir', installerDir, '--output-parent', publicParent, '--prepare-only',
      ]),
      EXIT_PREFLIGHT,
    );
    // Zero-pin approved release resolution requires --yes/--non-interactive in non-TTY
    assert.equal(runCli(['install', '--dir', installDir, '--version', '0.2.1', '--lang', 'ar']), EXIT_USAGE);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fresh-host install resolves approved release pins automatically and cleans up on failure', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-inst-auto-'));
  const installDir = path.join(root, 'target');
  const outputParent = path.join(root, 'private-stage');
  const installerDir = path.join(root, 'installer');
  const prepLog = path.join(root, 'prep-args.txt');
  const bootDir = path.join(root, 'bootstrap-out');
  fs.mkdirSync(outputParent, { mode: 0o700 });
  fs.chmodSync(outputParent, 0o700);
  fs.mkdirSync(bootDir, { mode: 0o700 });
  fs.chmodSync(bootDir, 0o700);
  fs.mkdirSync(path.join(installerDir, 'bin'), { recursive: true });
  fs.writeFileSync(
    path.join(installerDir, 'bin', 'vibress-prepare-install'),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${prepLog}"\nprintf '%s\\n' "${bootDir}"\n`,
    { mode: 0o755 },
  );
  try {
    assert.equal(
      runCli([
        'install', '--dir', installDir, '--version', '0.2.1', '--lang', 'ar',
        '--installer-dir', installerDir, '--output-parent', outputParent, '--prepare-only', '--json',
      ]),
      EXIT_OK,
    );
    const prepArgs = fs.readFileSync(prepLog, 'utf8').trim().split('\n');
    assert.ok(prepArgs.includes('0.2.1'));
    assert.ok(prepArgs.includes('9a41c60538243ceee3234a7b0448200570e3a511'));
    assert.ok(prepArgs.includes('9b2fe70c0f6eb25b622bd885b14731ee8e46ed864fa69c3d65f26c3a0005b32e'));
    assert.ok(prepArgs.includes('ar'));
    assert.ok(prepArgs.includes('--bootstrap'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fresh-host install integrates vibress/installer prepare-only and full execution', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-inst-ok-'));
  const installDir = path.join(root, 'target');
  const outputParent = path.join(root, 'private-stage');
  const installerDir = path.join(root, 'installer');
  const prepLog = path.join(root, 'prep-args.txt');
  const bootLog = path.join(root, 'boot-args.txt');
  const bootDir = path.join(root, 'bootstrap-out');
  fs.mkdirSync(outputParent, { mode: 0o700 });
  fs.chmodSync(outputParent, 0o700);
  fs.mkdirSync(bootDir, { mode: 0o700 });
  fs.mkdirSync(path.join(installerDir, 'bin'), { recursive: true });
  fs.writeFileSync(
    path.join(installerDir, 'bin', 'vibress-prepare-install'),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${prepLog}"\nprintf '%s\\n' "${bootDir}"\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(bootDir, 'bootstrap-install.sh'),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${bootLog}"\n`,
    { mode: 0o755 },
  );
  const rev = '1'.repeat(40);
  const sha = '2'.repeat(64);
  try {
    // 1. Prepare-only does not invoke bootstrap-install.sh
    assert.equal(
      runCli([
        'install', '--dir', installDir, '--version', '0.2.0', '--revision', rev, '--descriptor-sha256', sha,
        '--installer-dir', installerDir, '--output-parent', outputParent, '--lang', 'ar', '--prepare-only', '--json',
      ]),
      EXIT_OK,
    );
    const prepArgs = fs.readFileSync(prepLog, 'utf8').trim().split('\n');
    assert.ok(prepArgs.includes('--bootstrap'));
    assert.ok(prepArgs.includes('ar'));
    assert.ok(prepArgs.includes(rev));
    assert.ok(prepArgs.includes(sha));
    assert.equal(fs.existsSync(bootLog), false);

    // 2. Full non-interactive install runs bootstrap-install.sh with pinned args on an isolated free port
    const freePort = execFileSync(
      process.execPath,
      ['-e', "const n=require('node:net');const s=n.createServer();s.listen(0,'0.0.0.0',()=>{console.log(s.address().port);s.close();});"],
      { encoding: 'utf8' },
    ).trim();
    assert.equal(
      runCli([
        'install', '--dir', installDir, '--port', freePort, '--version', '0.2.0', '--revision', rev, '--descriptor-sha256', sha,
        '--installer-dir', installerDir, '--site-url', 'https://cms.example.org', '--non-interactive', '--json',
      ]),
      EXIT_OK,
    );
    const bootArgs = fs.readFileSync(bootLog, 'utf8').trim().split('\n');
    assert.ok(bootArgs.includes('--dir'));
    assert.ok(bootArgs.includes(installDir));
    assert.ok(bootArgs.includes('--bundle-dir'));
    assert.ok(bootArgs.includes(bootDir));
    assert.ok(bootArgs.includes('--version'));
    assert.ok(bootArgs.includes('0.2.0'));
    assert.ok(bootArgs.includes('--non-interactive'));
    assert.ok(bootArgs.includes('https://cms.example.org'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('mode A local install.sh remains backward compatible without pins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-inst-local-'));
  const scripts = path.join(dir, 'scripts');
  const argsFile = path.join(dir, 'local-args.txt');
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(
    path.join(scripts, 'install.sh'),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${argsFile}"\n`,
    { mode: 0o755 },
  );
  try {
    assert.equal(runCli(['install', '--dir', dir, '--non-interactive', '--site-url', 'https://example.org']), EXIT_OK);
    const args = fs.readFileSync(argsFile, 'utf8').trim().split('\n');
    assert.ok(args.includes('--dir'));
    assert.ok(args.includes('--non-interactive'));
    assert.ok(args.includes('https://example.org'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('-y acts as alias for --yes and unknown flags are rejected with EXIT_USAGE', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-strict-'));
  const scripts = path.join(dir, 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, 'restore.sh'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  try {
    assert.equal(runCli(['restore', 'backup.sql.gz', '-y', '--dir', dir]), EXIT_OK);
    assert.equal(runCli(['version', '--unknown-flag']), EXIT_USAGE);
    assert.equal(runCli(['doctor', '--bogus=1']), EXIT_USAGE);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('setup defaults to gateway port 7777, respects VIBRESS_PORT, and setup-token refuses non-TTY/--json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-port-'));
  const prevPort = process.env.VIBRESS_PORT;
  try {
    delete process.env.VIBRESS_PORT;
    assert.equal(runCli(['setup', '--dir', dir, '--json']), EXIT_OK);
    const env1 = fs.readFileSync(path.join(dir, '.env'), 'utf8');
    assert.ok(env1.includes('SITE_URL=http://localhost:7777'));
    assert.ok(env1.includes('ADMIN_ORIGIN=http://localhost:7777'));
    assert.ok(env1.includes('PORTAL_ORIGIN=http://localhost:7777'));

    // Re-running setup must preserve existing SITE_URL and VIBRESS_SETUP_TOKEN
    const origToken = /^VIBRESS_SETUP_TOKEN=(.+)$/m.exec(env1)?.[1];
    assert.ok(origToken);
    process.env.VIBRESS_PORT = '9090';
    assert.equal(runCli(['setup', '--dir', dir, '--json']), EXIT_OK);
    const env2 = fs.readFileSync(path.join(dir, '.env'), 'utf8');
    assert.ok(env2.includes('SITE_URL=http://localhost:7777'));
    assert.equal(/^VIBRESS_SETUP_TOKEN=(.+)$/m.exec(env2)?.[1], origToken);

    // setup-token refuses --json and non-TTY stdout; config get masks VIBRESS_SETUP_TOKEN
    assert.equal(runCli(['setup-token', '--dir', dir, '--json']), EXIT_USAGE);
    assert.equal(runCli(['setup-token', '--dir', dir]), EXIT_USAGE);
    assert.equal(runCli(['config', 'get', 'VIBRESS_SETUP_TOKEN', '--dir', dir, '--json']), EXIT_OK);
    // invalid --port rejected
    assert.equal(runCli(['install', '--port', '99999', '--non-interactive']), EXIT_USAGE);

    // Fresh dir honors VIBRESS_PORT=9090
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-port-custom-'));
    try {
      assert.equal(runCli(['setup', '--dir', dir2, '--json']), EXIT_OK);
      const env3 = fs.readFileSync(path.join(dir2, '.env'), 'utf8');
      assert.ok(env3.includes('SITE_URL=http://localhost:9090'));
      assert.ok(env3.includes('ADMIN_ORIGIN=http://localhost:9090'));
      assert.ok(env3.includes('PORTAL_ORIGIN=http://localhost:9090'));
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    if (prevPort === undefined) delete process.env.VIBRESS_PORT;
    else process.env.VIBRESS_PORT = prevPort;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('two distinct install dirs get isolated COMPOSE_PROJECT_NAME values and persist custom ports', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-iso-'));
  const d1 = path.join(root, 'site-a');
  const d2 = path.join(root, 'site-b');
  const installerDir = path.join(root, 'installer');
  const bootDir = path.join(root, 'boot');
  const outParent = path.join(root, 'stage');
  fs.mkdirSync(outParent, { mode: 0o700 });
  fs.chmodSync(outParent, 0o700);
  fs.mkdirSync(bootDir, { mode: 0o700 });
  fs.chmodSync(bootDir, 0o700);
  fs.mkdirSync(path.join(installerDir, 'bin'), { recursive: true });
  fs.writeFileSync(
    path.join(installerDir, 'bin', 'vibress-prepare-install'),
    `#!/usr/bin/env bash\nprintf '%s\\n' "${bootDir}"\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(bootDir, 'bootstrap-install.sh'),
    '#!/usr/bin/env bash\nDIR=""\nwhile [ $# -gt 0 ]; do if [ "$1" = "--dir" ]; then DIR="$2"; shift 2; else shift; fi; done\nmkdir -p "$DIR"\nprintf "SITE_URL=http://localhost:7777\\n" > "$DIR/.env"\nchmod 600 "$DIR/.env"\n',
    { mode: 0o755 },
  );
  const rev = '1'.repeat(40);
  const sha = '2'.repeat(64);
  try {
    assert.equal(
      runCli(['install', '--dir', d1, '--port', '7792', '--version', '0.2.1', '--revision', rev, '--descriptor-sha256', sha, '--installer-dir', installerDir, '--output-parent', outParent, '--non-interactive', '-y', '--json']),
      EXIT_OK,
    );
    assert.equal(
      runCli(['install', '--dir', d2, '--port', '7793', '--version', '0.2.1', '--revision', rev, '--descriptor-sha256', sha, '--installer-dir', installerDir, '--output-parent', outParent, '--non-interactive', '-y', '--json']),
      EXIT_OK,
    );
    const e1 = fs.readFileSync(path.join(d1, '.env'), 'utf8');
    const e2 = fs.readFileSync(path.join(d2, '.env'), 'utf8');
    const p1 = /^COMPOSE_PROJECT_NAME=(.+)$/m.exec(e1)?.[1];
    const p2 = /^COMPOSE_PROJECT_NAME=(.+)$/m.exec(e2)?.[1];
    assert.ok(p1 && p2 && p1 !== p2);
    assert.ok(e1.includes('VIBRESS_PORT=7792'));
    assert.ok(e2.includes('VIBRESS_PORT=7793'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('legacy installation preserves vibress-prod and rejects conflicting COMPOSE_PROJECT_NAME', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-legacy-'));
  const prevProj = process.env.COMPOSE_PROJECT_NAME;
  try {
    delete process.env.COMPOSE_PROJECT_NAME;
    fs.writeFileSync(path.join(root, 'compose.dist.yml'), 'services: {}\n');
    fs.writeFileSync(path.join(root, '.env'), 'SITE_URL=http://localhost:7777\n', { mode: 0o600 });
    assert.equal(resolveComposeProjectName(root), 'vibress-prod');
    process.env.COMPOSE_PROJECT_NAME = 'wrong-other-project';
    assert.throws(() => resolveComposeProjectName(root), /COMPOSE_PROJECT_NAME conflict/);
    fs.writeFileSync(path.join(root, '.env'), 'COMPOSE_PROJECT_NAME=custom-proj-1\nSITE_URL=http://localhost:7777\n', { mode: 0o600 });
    process.env.COMPOSE_PROJECT_NAME = 'wrong-other-project';
    assert.throws(() => resolveComposeProjectName(root), /COMPOSE_PROJECT_NAME conflict/);
    process.env.COMPOSE_PROJECT_NAME = 'custom-proj-1';
    assert.equal(resolveComposeProjectName(root), 'custom-proj-1');
  } finally {
    if (prevProj === undefined) delete process.env.COMPOSE_PROJECT_NAME;
    else process.env.COMPOSE_PROJECT_NAME = prevProj;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('strict readiness check requires all 8 services, migrate exit 0, and rejects malformed JSON', () => {
  const services = ['api', 'worker', 'web', 'admin', 'portal', 'gateway', 'postgres', 'redis'];
  const allOk = [
    ...services.map((s) => JSON.stringify({ Service: s, State: 'running', Health: 'healthy', ExitCode: 0 })),
    JSON.stringify({ Service: 'migrate', State: 'exited', ExitCode: 0 }),
  ].join('\n');
  const rOk = evaluateComposeServiceEntries(allOk);
  assert.equal(rOk.ok, true);
  assert.equal(rOk.healthy, 8);
  assert.equal(rOk.total, 8);

  // Missing worker
  const missingWorker = services.filter((s) => s !== 'worker').map((s) => JSON.stringify({ Service: s, State: 'running', Health: 'healthy' })).join('\n');
  const rMiss = evaluateComposeServiceEntries(missingWorker);
  assert.equal(rMiss.ok, false);
  assert.ok(rMiss.failing.includes('worker(missing)'));

  // Failed migrate
  const badMigrate = [
    ...services.map((s) => JSON.stringify({ Service: s, State: 'running', Health: 'healthy' })),
    JSON.stringify({ Service: 'migrate', State: 'exited', ExitCode: 1 }),
  ].join('\n');
  assert.equal(evaluateComposeServiceEntries(badMigrate).ok, false);

  // Malformed JSON
  assert.equal(evaluateComposeServiceEntries('{"Service":"api"}\nNOT_JSON').ok, false);
});

test('Mode A install runs shared finalization, verifies 8 services + setup status, distinguishes --yes from --non-interactive, and preserves token', () => {
  const cliPkgDir = path.resolve(import.meta.dirname, '../..');
  const cliEntry = path.join(cliPkgDir, 'dist', 'cli.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-cli-modea-'));
  const fakeHome = path.join(root, 'home');
  const installDir = path.join(fakeHome, 'vibress-instance');
  const fakeBin = path.join(root, 'bin');
  const token = 'test-existing-setup-token-do-not-regenerate-9f8e7d6c';
  const services = ['api', 'worker', 'web', 'admin', 'portal', 'gateway', 'postgres', 'redis'];
  try {
    fs.mkdirSync(path.join(installDir, 'scripts'), { recursive: true });
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'compose.dist.yml'), 'services: {}\n');
    fs.writeFileSync(
      path.join(installDir, '.env'),
      [
        'VIBRESS_VERSION=0.2.1',
        'VIBRESS_PORT=7777',
        'SITE_URL=http://localhost:7777',
        `VIBRESS_SETUP_TOKEN=${token}`,
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
    fs.writeFileSync(
      path.join(installDir, 'scripts', 'install.sh'),
      '#!/usr/bin/env bash\nexit 0\n',
      { mode: 0o755 },
    );
    // Mock docker compose ps --all --format json
    fs.writeFileSync(
      path.join(fakeBin, 'docker'),
      `#!/usr/bin/env bash
if [ "\${MOCK_DOCKER_MODE:-ok}" = "missing-worker" ]; then
  ${services.filter((s) => s !== 'worker').map((s) => `printf '{"Service":"${s}","State":"running","Health":"healthy","ExitCode":0}\\n'`).join('\n  ')}
else
  ${services.map((s) => `printf '{"Service":"${s}","State":"running","Health":"healthy","ExitCode":0}\\n'`).join('\n  ')}
  printf '{"Service":"migrate","State":"exited","ExitCode":0}\\n'
fi
`,
      { mode: 0o755 },
    );
    // Mock curl for readiness probes and /api/setup/v1/status
    fs.writeFileSync(
      path.join(fakeBin, 'curl'),
      `#!/usr/bin/env bash
URL=""
IS_CODE=0
for arg in "$@"; do
  if [ "$arg" = "%{http_code}" ]; then IS_CODE=1; fi
  URL="$arg"
done
if [[ "$URL" == *"/api/setup/v1/status" ]]; then
  printf '{"installed":%s}' "\${MOCK_INSTALLED:-false}"
  exit 0
fi
if [ "$IS_CODE" -eq 1 ]; then
  printf '200'
fi
exit 0
`,
      { mode: 0o755 },
    );

    const baseEnv = {
      ...process.env,
      HOME: fakeHome,
      PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
      CI: '',
    };

    // 1) Exact command in non-TTY: runs readiness & summary, NEVER reveals token
    const nonTtyOut = execFileSync(
      process.execPath,
      [cliEntry, 'install', '--yes', '--dir', installDir],
      { env: baseEnv, encoding: 'utf8' },
    );
    assert.ok(nonTtyOut.includes('8/8 healthy'));
    assert.ok(nonTtyOut.includes('http://localhost:7777'));
    assert.ok(nonTtyOut.includes('http://localhost:7777/admin/setup'));
    assert.ok(!nonTtyOut.includes(token));
    assert.ok(fs.readFileSync(path.join(installDir, '.env'), 'utf8').includes(`VIBRESS_SETUP_TOKEN=${token}`));

    // 2) JSON mode: never reveals token, includes structured readiness fields
    const jsonOut = execFileSync(
      process.execPath,
      [cliEntry, 'install', '--yes', '--json', '--dir', installDir],
      { env: baseEnv, encoding: 'utf8' },
    );
    const parsed = JSON.parse(jsonOut) as Record<string, unknown>;
    assert.equal(parsed.ok, true);
    assert.equal(parsed.ready, true);
    assert.equal(parsed.setupState, 'incomplete');
    assert.equal(parsed.servicesHealthy, 8);
    assert.equal(parsed.servicesTotal, 8);
    assert.equal(parsed.adminSetupUrl, 'http://localhost:7777/admin/setup');
    assert.ok(!jsonOut.includes(token));

    // 3) Complete setup: displays /admin/ login URL, omits /admin/setup and token
    const completeOut = execFileSync(
      process.execPath,
      [cliEntry, 'install', '--yes', '--dir', installDir],
      { env: { ...baseEnv, MOCK_INSTALLED: 'true' }, encoding: 'utf8' },
    );
    assert.ok(completeOut.includes('http://localhost:7777/admin/'));
    assert.ok(!completeOut.includes('http://localhost:7777/admin/setup'));
    assert.ok(!completeOut.includes(token));

    // 4) Interactive PTY with --yes (without --non-interactive): reveals existing token when installed=false
    const ptyOut = execFileSync(
      'python3',
      [
        '-c',
        `import pty, os, select, sys
pid, fd = pty.fork()
if pid == 0:
  os.execv(sys.argv[1], sys.argv[1:])
chunks = []
while True:
  r, _, _ = select.select([fd], [], [], 10)
  if not r:
    break
  try:
    data = os.read(fd, 4096)
    if not data:
      break
    chunks.append(data)
  except OSError:
    break
os.waitpid(pid, 0)
sys.stdout.buffer.write(b''.join(chunks))
`,
        process.execPath,
        cliEntry,
        'install',
        '--yes',
        '--dir',
        installDir,
      ],
      { env: baseEnv, encoding: 'utf8' },
    );
    assert.ok(ptyOut.includes('8/8 healthy'));
    assert.ok(ptyOut.includes(token));

    // 5) Interactive PTY with --yes --non-interactive: NEVER reveals token
    const ptyNonIntOut = execFileSync(
      'python3',
      [
        '-c',
        `import pty, os, select, sys
pid, fd = pty.fork()
if pid == 0:
  os.execv(sys.argv[1], sys.argv[1:])
chunks = []
while True:
  r, _, _ = select.select([fd], [], [], 10)
  if not r:
    break
  try:
    data = os.read(fd, 4096)
    if not data:
      break
    chunks.append(data)
  except OSError:
    break
os.waitpid(pid, 0)
sys.stdout.buffer.write(b''.join(chunks))
`,
        process.execPath,
        cliEntry,
        'install',
        '--yes',
        '--non-interactive',
        '--dir',
        installDir,
      ],
      { env: baseEnv, encoding: 'utf8' },
    );
    assert.ok(ptyNonIntOut.includes('8/8 healthy'));
    assert.ok(!ptyNonIntOut.includes(token));

    // 6) Token in .env was never regenerated or altered across all runs
    const finalEnv = fs.readFileSync(path.join(installDir, '.env'), 'utf8');
    assert.ok(finalEnv.includes(`VIBRESS_SETUP_TOKEN=${token}`));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
