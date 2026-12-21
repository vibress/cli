import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { EXIT_LOCK, EXIT_OK, EXIT_PREFLIGHT, EXIT_USAGE, runCli } from '../cli.js';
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
      assert.equal(parsed.version, '0.2.0');
      assert.ok(typeof parsed.node === 'string' && parsed.node.startsWith('v'));
      assert.equal(parsed.platform, process.platform);
      assert.equal(parsed.arch, process.arch);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
