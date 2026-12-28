#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseEnvFile, runDoctor } from './doctor.js';
import { resolveLocale, t, type CliLocale } from './i18n.js';
import { acquireOperationLock } from './lock.js';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;
export const EXIT_LOCK = 3;
export const EXIT_PREFLIGHT = 4;

const SECRET_KEY_RE = /(PASSWORD|SECRET|KEY|TOKEN|PASS|ACCESS_KEY_ID|PRIVATE_KEY|CREDENTIAL)/i;
const URL_CRED_KEY_RE = /(DATABASE_URL|REDIS_URL|URL|URI|DSN)$/i;
const STABLE_SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const REVISION_RE = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

const DEFAULT_GATEWAY_PORT = '7777';

function readCliVersion(): string {
  try {
    const raw = fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const pkg = JSON.parse(raw) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {
    // fallback if package.json is absent in a minimal invocation
  }
  return '0.2.3';
}

function isValidPort(raw: string): boolean {
  if (!/^\d+$/.test(raw)) return false;
  const n = Number(raw);
  return n >= 1 && n <= 65535;
}

function isPortAvailable(port: string): boolean {
  const res = spawnSync(
    process.execPath,
    [
      '-e',
      `const net=require('node:net');const s=net.createServer();s.once('error',()=>process.exit(1));s.listen(${Number(port)},'0.0.0.0',()=>s.close(()=>process.exit(0)));`,
    ],
    { stdio: 'ignore' },
  );
  return res.status === 0;
}

function findNextAvailablePort(startPort: number): string | null {
  for (let p = startPort + 1; p <= Math.min(startPort + 50, 65535); p += 1) {
    if (isPortAvailable(String(p))) return String(p);
  }
  return null;
}

function resolveGatewayPort(installDir: string, explicitPort?: string): string {
  if (explicitPort && isValidPort(explicitPort)) return explicitPort;
  const envPath = path.join(installDir, '.env');
  const fileEnv = fs.existsSync(envPath) ? parseEnvFile(fs.readFileSync(envPath, 'utf8')) : {};
  const raw = process.env.VIBRESS_PORT ?? fileEnv.VIBRESS_PORT ?? DEFAULT_GATEWAY_PORT;
  return isValidPort(raw) ? raw : DEFAULT_GATEWAY_PORT;
}

function resolveEffectiveSiteUrl(installDir: string, explicitSiteUrl?: string, explicitPort?: string): string {
  if (explicitSiteUrl !== undefined) return explicitSiteUrl;
  const envPath = path.join(installDir, '.env');
  if (fs.existsSync(envPath)) {
    const fileEnv = parseEnvFile(fs.readFileSync(envPath, 'utf8'));
    if (fileEnv.SITE_URL && isValidSiteUrl(fileEnv.SITE_URL)) return fileEnv.SITE_URL;
  }
  return `http://localhost:${resolveGatewayPort(installDir, explicitPort)}`;
}

function resolveProbeBase(installDir: string, siteUrl: string, explicitPort?: string): string {
  try {
    const parsed = new URL(siteUrl);
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1') {
      return siteUrl.replace(/\/+$/, '');
    }
  } catch {
    // fall through
  }
  return `http://127.0.0.1:${resolveGatewayPort(installDir, explicitPort)}`;
}

const REQUIRED_SERVICES = ['api', 'worker', 'web', 'admin', 'portal', 'gateway', 'postgres', 'redis'] as const;
const LEGACY_PROJECT_NAME = 'vibress-prod';

function hasInstallFiles(dirPath: string): boolean {
  return (
    fs.existsSync(path.join(dirPath, 'compose.dist.yml')) ||
    fs.existsSync(path.join(dirPath, 'compose.prod.yml'))
  );
}

export function resolveComposeProjectName(installDir: string): string {
  const envPath = path.join(installDir, '.env');
  const fileEnv = isRegularNonSymlinkFile(envPath) ? parseEnvFile(fs.readFileSync(envPath, 'utf8')) : {};
  const persisted = fileEnv.COMPOSE_PROJECT_NAME?.trim();
  const inherited = process.env.COMPOSE_PROJECT_NAME?.trim();

  if (persisted) {
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(persisted)) {
      throw new Error(`Invalid COMPOSE_PROJECT_NAME in ${envPath}: ${persisted}`);
    }
    if (inherited && inherited !== persisted) {
      throw new Error(
        `COMPOSE_PROJECT_NAME conflict: environment specifies "${inherited}" but ${envPath} pins "${persisted}". Unset COMPOSE_PROJECT_NAME or pass the matching --dir.`,
      );
    }
    return persisted;
  }

  // Legacy existing installations without COMPOSE_PROJECT_NAME keep vibress-prod
  // rather than silently creating a replacement hash-named stack and new volumes.
  if (hasInstallFiles(installDir) || isRegularNonSymlinkFile(envPath)) {
    if (inherited && inherited !== LEGACY_PROJECT_NAME) {
      throw new Error(
        `COMPOSE_PROJECT_NAME conflict: environment specifies "${inherited}" for legacy installation at ${installDir} (expected "${LEGACY_PROJECT_NAME}").`,
      );
    }
    return LEGACY_PROJECT_NAME;
  }

  if (inherited && /^[a-z0-9][a-z0-9_-]*$/i.test(inherited)) {
    return inherited;
  }
  const resolved = path.resolve(installDir);
  const base = path.basename(resolved).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'site';
  const hash = createHash('sha256').update(resolved).digest('hex').slice(0, 6);
  return `vibress-${base}-${hash}`;
}

function persistEnvKeys(installDir: string, updates: Record<string, string>, preserveExisting = true): void {
  const envPath = path.join(installDir, '.env');
  if (!isRegularNonSymlinkFile(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  const existing = parseEnvFile(content);
  const lines = content.split(/\r?\n/).filter((l) => l.length > 0);
  for (const [key, value] of Object.entries(updates)) {
    if (preserveExisting && Object.hasOwn(existing, key) && existing[key]) continue;
    const filteredIdx = lines.findIndex((l) => l.startsWith(`${key}=`));
    if (filteredIdx >= 0) {
      lines[filteredIdx] = `${key}=${value}`;
    } else {
      lines.push(`${key}=${value}`);
    }
  }
  fs.writeFileSync(envPath, `${lines.join('\n')}\n`, { mode: 0o600 });
  fs.chmodSync(envPath, 0o600);
}

function isInteractiveLocalTty(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI);
}

function readSetupToken(installDir: string): string | null {
  const envPath = path.join(installDir, '.env');
  if (!isRegularNonSymlinkFile(envPath)) return null;
  const fileEnv = parseEnvFile(fs.readFileSync(envPath, 'utf8'));
  const token = fileEnv.VIBRESS_SETUP_TOKEN?.trim();
  return token ? token : null;
}

function querySetupInstalledState(probeBase: string): 'incomplete' | 'complete' | 'unknown' {
  const res = spawnSync('curl', ['-s', '--max-time', '5', `${probeBase}/api/setup/v1/status`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (res.status !== 0) return 'unknown';
  try {
    const data = JSON.parse(res.stdout ?? '') as { installed?: unknown };
    if (data.installed === false) return 'incomplete';
    if (data.installed === true) return 'complete';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

function sleepMs(ms: number): void {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, ms);
}

function probeHttpOk(url: string): boolean {
  const res = spawnSync('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '3', url], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const code = (res.stdout ?? '').trim();
  return code === '200' || code === '302' || code === '307';
}

export function evaluateComposeServiceEntries(raw: string): { ok: boolean; healthy: number; total: number; failing: string[] } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, healthy: 0, total: REQUIRED_SERVICES.length, failing: ['no services'] };
  const entries: Array<{ Service?: string; State?: string; Health?: string; ExitCode?: number }> = [];
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed) as unknown;
      if (!Array.isArray(arr)) return { ok: false, healthy: 0, total: REQUIRED_SERVICES.length, failing: ['invalid compose ps json'] };
      entries.push(...(arr as typeof entries));
    } catch {
      return { ok: false, healthy: 0, total: REQUIRED_SERVICES.length, failing: ['invalid compose ps json'] };
    }
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line) as unknown;
        if (!obj || typeof obj !== 'object') {
          return { ok: false, healthy: 0, total: REQUIRED_SERVICES.length, failing: ['malformed compose ps json'] };
        }
        entries.push(obj as (typeof entries)[number]);
      } catch {
        return { ok: false, healthy: 0, total: REQUIRED_SERVICES.length, failing: ['malformed compose ps json'] };
      }
    }
  }
  const failing: string[] = [];
  const seen = new Set<string>();
  let healthy = 0;
  for (const e of entries) {
    const svc = e.Service ?? 'unknown';
    if (svc === 'migrate') {
      if (e.State !== 'exited' || e.ExitCode !== 0) {
        failing.push(`migrate(${e.State ?? 'unknown'}/exit=${String(e.ExitCode)})`);
      }
      continue;
    }
    if ((REQUIRED_SERVICES as readonly string[]).includes(svc)) {
      seen.add(svc);
      if (e.State === 'running' && (e.Health === 'healthy' || !e.Health)) {
        healthy += 1;
      } else {
        failing.push(`${svc}(${e.State ?? 'unknown'}${e.Health ? `/${e.Health}` : ''})`);
      }
    }
  }
  for (const req of REQUIRED_SERVICES) {
    if (!seen.has(req)) failing.push(`${req}(missing)`);
  }
  return { ok: failing.length === 0 && healthy === REQUIRED_SERVICES.length, healthy, total: REQUIRED_SERVICES.length, failing };
}

function checkComposeServiceHealth(installDir: string, projectName: string): { ok: boolean; healthy: number; total: number; failing: string[] } {
  const composeFile = resolveComposeFile(installDir);
  const res = spawnSync('docker', ['compose', '-p', projectName, '-f', composeFile, 'ps', '--all', '--format', 'json'], {
    cwd: installDir,
    env: { ...loadInstallEnv(installDir), COMPOSE_PROJECT_NAME: projectName },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (res.status !== 0) return { ok: false, healthy: 0, total: REQUIRED_SERVICES.length, failing: ['docker compose ps'] };
  return evaluateComposeServiceEntries(res.stdout ?? '');
}

interface ReadinessResult {
  ready: boolean;
  healthy: number;
  total: number;
  failedChecks: string[];
  setupState: 'incomplete' | 'complete' | 'unknown';
}

function waitForInstallReadiness(installDir: string, siteUrl: string, projectName: string, explicitPort?: string, timeoutSec = 90): ReadinessResult {
  const probeBase = resolveProbeBase(installDir, siteUrl, explicitPort);
  const checks: Array<{ name: string; url: string }> = [
    { name: 'api (/api/health/ready)', url: `${probeBase}/api/health/ready` },
    { name: 'web (/)', url: `${probeBase}/` },
    { name: 'admin (/admin/)', url: `${probeBase}/admin/` },
    { name: 'setup (/admin/setup)', url: `${probeBase}/admin/setup` },
    { name: 'portal (/portal/)', url: `${probeBase}/portal/` },
  ];
  const deadline = Date.now() + timeoutSec * 1000;
  let lastFailed: string[] = checks.map((c) => c.name);
  let lastHealthy = 0;
  let lastTotal = 0;
  while (Date.now() < deadline) {
    const svcHealth = checkComposeServiceHealth(installDir, projectName);
    lastHealthy = svcHealth.healthy;
    lastTotal = svcHealth.total;
    lastFailed = [...svcHealth.failing];
    for (const c of checks) {
      if (!probeHttpOk(c.url)) lastFailed.push(c.name);
    }
    if (svcHealth.ok && lastFailed.length === 0) {
      const setupState = querySetupInstalledState(probeBase);
      if (setupState !== 'unknown') {
        return { ready: true, healthy: svcHealth.healthy, total: svcHealth.total, failedChecks: [], setupState };
      }
      lastFailed.push('setup-state (/api/setup/v1/status)');
    }
    sleepMs(2000);
  }
  return { ready: false, healthy: lastHealthy, total: lastTotal, failedChecks: lastFailed, setupState: 'unknown' };
}

interface FinalizeInstallOptions {
  installDir: string;
  locale: CliLocale;
  json: boolean;
  nonInteractive: boolean;
  projectName: string;
  selectedPort: string;
  effectiveSiteUrl: string;
  coreVersion?: string | undefined;
  revision?: string | undefined;
  emit: (payload: Record<string, unknown>, text: string) => void;
}

export function finalizeInstallation(opts: FinalizeInstallOptions): number {
  const {
    installDir,
    locale,
    json,
    nonInteractive,
    projectName,
    selectedPort,
    effectiveSiteUrl,
    coreVersion,
    revision,
    emit,
  } = opts;

  const hasCompose = hasInstallFiles(installDir);
  let setupState: 'incomplete' | 'complete' | 'unknown' = 'unknown';
  let healthyCount = 0;
  let totalCount = 0;
  if (hasCompose) {
    if (!json) console.log(`${t(locale, 'installReadinessWaiting')}...`);
    const readiness = waitForInstallReadiness(installDir, effectiveSiteUrl, projectName, selectedPort);
    if (!readiness.ready) {
      console.error(`${t(locale, 'installReadinessTimeout')} (${readiness.failedChecks.join(', ')})`);
      return EXIT_ERROR;
    }
    setupState = readiness.setupState;
    healthyCount = readiness.healthy;
    totalCount = readiness.total;
    if (!json) console.log(t(locale, 'installReadinessReady'));
  }

  const baseUrl = effectiveSiteUrl.replace(/\/+$/, '');
  const adminDashboardUrl = `${baseUrl}/admin/`;
  const adminSetupUrl = `${baseUrl}/admin/setup`;
  const lines = [
    '',
    t(locale, 'installComplete'),
    '',
    ...(coreVersion ? [`${t(locale, 'installCoreVersionLabel')}: ${coreVersion}`] : []),
    ...(totalCount > 0 ? [`${t(locale, 'installServicesLabel')}: ${healthyCount}/${totalCount} healthy`] : []),
    `${t(locale, 'installDirLabel')}: ${installDir}`,
    '',
    `${t(locale, 'installWebsiteUrl')}:`,
    baseUrl,
    '',
    `${t(locale, 'installAdminDashboardUrl')}:`,
    adminDashboardUrl,
  ];
  if (setupState === 'incomplete') {
    lines.push('', `${t(locale, 'installAdminSetupUrl')}:`, adminSetupUrl);
    lines.push('', t(locale, 'installNextStep'));
    lines.push(`${t(locale, 'installSetupKeyHint')} vibress setup-token --dir "${installDir}"`);
  } else if (setupState === 'complete') {
    lines.push('', t(locale, 'installSetupAlreadyComplete'));
  } else {
    lines.push('', t(locale, 'installSetupStatusUnknown'));
  }
  emit(
    {
      ok: true,
      ready: true,
      setupState,
      ...(coreVersion ? { version: coreVersion } : {}),
      ...(revision ? { revision } : {}),
      installDir,
      projectName,
      servicesHealthy: healthyCount,
      servicesTotal: totalCount,
      port: selectedPort,
      siteUrl: baseUrl,
      adminDashboardUrl,
      ...(setupState === 'incomplete' ? { adminSetupUrl } : {}),
    },
    lines.join('\n'),
  );
  // Distinguish --yes from --non-interactive: reveal existing token ONLY when
  // setup is confirmed incomplete, not in JSON/CI/non-interactive/redirected output.
  if (setupState === 'incomplete' && !json && !nonInteractive && isInteractiveLocalTty()) {
    const token = readSetupToken(installDir);
    if (token) {
      console.log('');
      console.log(t(locale, 'installSetupKeyHeader'));
      console.log(token);
    }
  }
  return EXIT_OK;
}

function isUnsafeInstallDir(targetDir: string): boolean {
  const resolved = path.resolve(targetDir);
  if (resolved === path.resolve(os.homedir())) return true;
  if (fs.existsSync(path.join(resolved, '.git'))) return true;
  return false;
}

interface ApprovedReleaseRecord {
  version: string;
  tag: string;
  channel: string;
  revoked: boolean;
  revision: string;
  descriptorSha256: string;
}

interface ReleaseRegistry {
  schemaVersion: number;
  repository: string;
  defaultVersion: string;
  releases: Record<string, ApprovedReleaseRecord>;
}

function loadReleaseRegistry(): ReleaseRegistry | null {
  try {
    const raw = fs.readFileSync(new URL('../releases.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as Partial<ReleaseRegistry>;
    if (
      parsed.schemaVersion !== 1 ||
      parsed.repository !== 'vibress/vibress' ||
      typeof parsed.defaultVersion !== 'string' ||
      !parsed.releases ||
      typeof parsed.releases !== 'object'
    ) {
      return null;
    }
    return parsed as ReleaseRegistry;
  } catch {
    return null;
  }
}

function resolveBundledInstallerDir(): string | null {
  try {
    const candidate = fileURLToPath(new URL('../installer', import.meta.url));
    const manifestPath = path.join(candidate, 'VENDORED_FROM.json');
    if (!isRegularNonSymlinkFile(manifestPath)) return null;
    return candidate;
  } catch {
    return null;
  }
}

function verifyBundledInstaller(installerDir: string): boolean {
  try {
    const manifestPath = path.join(installerDir, 'VENDORED_FROM.json');
    if (!isRegularNonSymlinkFile(manifestPath)) return false;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      repository?: unknown;
      revision?: unknown;
      files?: Record<string, unknown>;
    };
    if (
      manifest.repository !== 'vibress/installer' ||
      typeof manifest.revision !== 'string' ||
      !REVISION_RE.test(manifest.revision) ||
      !manifest.files ||
      typeof manifest.files !== 'object'
    ) {
      return false;
    }
    const requiredFiles = [
      'bin/vibress-preflight',
      'bin/vibress-fetch-release',
      'bin/vibress-prepare-install',
      'scripts/prepare_bootstrap.py',
    ];
    for (const rel of requiredFiles) {
      const expected = manifest.files[rel];
      if (typeof expected !== 'string' || !SHA256_RE.test(expected)) return false;
      const fullPath = path.join(installerDir, rel);
      if (!isRegularNonSymlinkFile(fullPath)) return false;
      const actual = createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
      if (actual !== expected) return false;
    }
    return true;
  } catch {
    return false;
  }
}

const CLI_VERSION = readCliVersion();

function maskSecret(key: string, value: string): string {
  if (URL_CRED_KEY_RE.test(key)) {
    if (SECRET_KEY_RE.test(key)) return '********';
    return value.replace(/:\/\/([^:@/\s]*)(?::([^@/\s]+))?@/g, (_m, user: string, pass?: string) =>
      pass !== undefined ? `://${user}:********@` : '://********@',
    );
  }
  if (!SECRET_KEY_RE.test(key)) return value;
  return '********';
}

function resolveComposeFile(installDir: string): string {
  const distFile = path.join(installDir, 'compose.dist.yml');
  const prodFile = path.join(installDir, 'compose.prod.yml');
  const envPath = path.join(installDir, '.env');
  if (fs.existsSync(distFile) && (!fs.existsSync(prodFile) || (fs.existsSync(envPath) && fs.readFileSync(envPath, 'utf8').includes('VIBRESS_API_DIGEST=')))) {
    return distFile;
  }
  if (fs.existsSync(prodFile)) return prodFile;
  if (fs.existsSync(distFile)) return distFile;
  throw new Error(`Missing compose.dist.yml or compose.prod.yml in ${installDir}`);
}

function loadInstallEnv(installDir: string): NodeJS.ProcessEnv {
  const envPath = path.join(installDir, '.env');
  const fileEnv = fs.existsSync(envPath) ? parseEnvFile(fs.readFileSync(envPath, 'utf8')) : {};
  const merged = { ...fileEnv, ...process.env };
  if (!merged.COMPOSE_PROJECT_NAME) {
    merged.COMPOSE_PROJECT_NAME = resolveComposeProjectName(installDir);
  }
  return merged;
}

function runCompose(installDir: string, args: string[], inherit = true): number {
  const composeFile = resolveComposeFile(installDir);
  const projectName = resolveComposeProjectName(installDir);
  const res = spawnSync('docker', ['compose', '-p', projectName, '-f', composeFile, ...args], {
    cwd: installDir,
    env: { ...loadInstallEnv(installDir), COMPOSE_PROJECT_NAME: projectName },
    stdio: inherit ? 'inherit' : 'pipe',
    encoding: 'utf8',
  });
  return res.status ?? 1;
}

function ensureInstallDir(installDir: string): void {
  if (!fs.existsSync(installDir)) {
    fs.mkdirSync(installDir, { recursive: true, mode: 0o700 });
  }
}

function withLock<T>(installDir: string, operation: string, fn: () => T, onExtraCleanup?: () => void): T {
  const lock = acquireOperationLock(installDir, operation);
  const cleanupAll = () => {
    lock.release();
    onExtraCleanup?.();
  };
  const onSigint = () => {
    cleanupAll();
    process.exit(130);
  };
  const onSigterm = () => {
    cleanupAll();
    process.exit(143);
  };
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);
  try {
    return fn();
  } finally {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    lock.release();
  }
}

function isRegularNonSymlinkFile(filePath: string): boolean {
  try {
    const lst = fs.lstatSync(filePath);
    return lst.isFile() && !lst.isSymbolicLink();
  } catch {
    return false;
  }
}

function validatePrivateDirectory(dirPath: string): boolean {
  if (!path.isAbsolute(dirPath) || /[\r\n\0]/.test(dirPath)) return false;
  try {
    const lst = fs.lstatSync(dirPath);
    if (!lst.isDirectory() || lst.isSymbolicLink()) return false;
    if (typeof process.getuid === 'function' && lst.uid !== process.getuid()) return false;
    return (lst.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

function confirmInteractive(prompt: string): boolean {
  process.stderr.write(prompt);
  const buf = Buffer.alloc(64);
  try {
    const bytes = fs.readSync(0, buf, 0, buf.length, null);
    const answer = buf.subarray(0, bytes).toString('utf8').trim().toLowerCase();
    return answer === 'y' || answer === 'yes' || answer === 'نعم';
  } catch {
    return false;
  }
}

function requireConfirmation(locale: CliLocale, yes: boolean, nonInteractive: boolean, promptKey = 'confirmPrompt', requiredKey = 'confirmRequired'): number | null {
  if (yes) return null;
  if (!nonInteractive && process.stdin.isTTY) {
    if (confirmInteractive(t(locale, promptKey))) return null;
    console.error(t(locale, 'cancelled'));
    return EXIT_ERROR;
  }
  console.error(t(locale, requiredKey));
  return EXIT_USAGE;
}

function isValidSiteUrl(raw: string): boolean {
  if (/[\r\n\0]/.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isStandaloneVersionFlag(argv: string[]): boolean {
  if (argv.length === 0) return false;
  const remaining: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--json') continue;
    if (arg === '--lang' || arg === '--locale') {
      i += 1;
      continue;
    }
    if (arg.startsWith('--lang=') || arg.startsWith('--locale=')) continue;
    remaining.push(arg);
  }
  return remaining.length === 1 && (remaining[0] === '--version' || remaining[0] === '-v');
}

export function runCli(argv: string[]): number {
  if (isStandaloneVersionFlag(argv)) {
    const json = argv.includes('--json');
    const payload = { version: CLI_VERSION, node: process.version, platform: process.platform, arch: process.arch };
    if (json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(`vibress v${CLI_VERSION} (node ${process.version}, ${process.platform}/${process.arch})`);
    }
    return EXIT_OK;
  }

  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        dir: { type: 'string' },
        port: { type: 'string' },
        json: { type: 'boolean', default: false },
        yes: { type: 'boolean', short: 'y', default: false },
        'non-interactive': { type: 'boolean', default: false },
        'purge-data': { type: 'boolean', default: false },
        locale: { type: 'string' },
        lang: { type: 'string' },
        service: { type: 'string' },
        tail: { type: 'string', default: '100' },
        follow: { type: 'boolean', default: false },
        'site-url': { type: 'string' },
        version: { type: 'string' },
        revision: { type: 'string' },
        'descriptor-sha256': { type: 'string' },
        'installer-dir': { type: 'string' },
        'output-parent': { type: 'string' },
        'prepare-only': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(msg);
    return EXIT_USAGE;
  }
  const { values, positionals } = parsed;

  const explicitLocale = typeof values.lang === 'string'
    ? values.lang
    : typeof values.locale === 'string'
      ? values.locale
      : undefined;
  const locale = resolveLocale(explicitLocale);
  const json = Boolean(values.json);
  const yes = Boolean(values.yes);
  const nonInteractive = Boolean(values['non-interactive']);
  const command = positionals[0] ?? 'help';
  const explicitPort = typeof values.port === 'string' ? values.port : undefined;
  if (explicitPort !== undefined && !isValidPort(explicitPort)) {
    console.error(t(locale, 'installPortInvalid'));
    return EXIT_USAGE;
  }
  const hasExplicitDir = typeof values.dir === 'string';
  const defaultInstanceDir = path.join(os.homedir(), 'vibress-instance');
  const lifecycleCommands = new Set([
    'status', 'logs', 'start', 'stop', 'restart', 'backup', 'restore',
    'rollback', 'update', 'config', 'setup-token', 'uninstall',
  ]);
  let resolvedDir: string;
  if (hasExplicitDir) {
    resolvedDir = values.dir as string;
  } else if (command === 'install') {
    resolvedDir = defaultInstanceDir;
  } else if (lifecycleCommands.has(command) || command === 'doctor') {
    if (hasInstallFiles(process.cwd()) || isRegularNonSymlinkFile(path.join(process.cwd(), '.env'))) {
      resolvedDir = process.cwd();
    } else if (hasInstallFiles(defaultInstanceDir) || isRegularNonSymlinkFile(path.join(defaultInstanceDir, '.env'))) {
      resolvedDir = defaultInstanceDir;
    } else {
      resolvedDir = process.cwd();
    }
  } else {
    resolvedDir = process.cwd();
  }
  const installDir = path.resolve(resolvedDir);

  const emit = (payload: Record<string, unknown>, humanText: string) => {
    if (json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(humanText);
    }
  };

  if (values.help || command === 'help') {
    console.log(t(locale, 'helpText'));
    return EXIT_OK;
  }

  try {
    switch (command) {
      case 'version': {
        emit(
          { version: CLI_VERSION, node: process.version, platform: process.platform, arch: process.arch },
          `vibress v${CLI_VERSION} (node ${process.version}, ${process.platform}/${process.arch})`,
        );
        return EXIT_OK;
      }

      case 'doctor': {
        const report = runDoctor(installDir);
        emit(
          { ...report, message: t(locale, report.ok ? 'doctorPassed' : 'doctorFailed') },
          [
            t(locale, report.ok ? 'doctorPassed' : 'doctorFailed'),
            ...report.checks.map((c) => `  [${c.status.toUpperCase()}] ${c.name}: ${c.detail}`),
          ].join('\n'),
        );
        return report.ok ? EXIT_OK : EXIT_PREFLIGHT;
      }

      case 'setup': {
        ensureInstallDir(installDir);
        return withLock(installDir, 'setup', () => {
          const envPath = path.join(installDir, '.env');
          const examplePath = path.join(installDir, 'infrastructure', 'env.prod.example');
          const existing = fs.existsSync(envPath) ? parseEnvFile(fs.readFileSync(envPath, 'utf8')) : {};
          const template = fs.existsSync(examplePath) ? parseEnvFile(fs.readFileSync(examplePath, 'utf8')) : {};
          const siteUrl = typeof values['site-url'] === 'string'
            ? values['site-url']
            : existing.SITE_URL ?? resolveEffectiveSiteUrl(installDir, undefined, explicitPort);
          if (!isValidSiteUrl(siteUrl)) {
            console.error(t(locale, 'installInvalidSiteUrl'));
            return EXIT_USAGE;
          }

          const merged: Record<string, string> = {
            ...template,
            ...existing,
            SITE_URL: siteUrl,
            ADMIN_ORIGIN: existing.ADMIN_ORIGIN ?? siteUrl,
            PORTAL_ORIGIN: existing.PORTAL_ORIGIN ?? siteUrl,
            ...(explicitPort !== undefined && !existing.VIBRESS_PORT ? { VIBRESS_PORT: explicitPort } : {}),
            POSTGRES_PASSWORD: existing.POSTGRES_PASSWORD || randomBytes(24).toString('hex'),
            POSTGRES_APP_PASSWORD: existing.POSTGRES_APP_PASSWORD || randomBytes(24).toString('hex'),
            POSTGRES_WORKER_PASSWORD: existing.POSTGRES_WORKER_PASSWORD || randomBytes(24).toString('hex'),
            VIBRESS_ENCRYPTION_KEY: existing.VIBRESS_ENCRYPTION_KEY || randomBytes(32).toString('hex'),
            NEWSLETTER_UNSUBSCRIBE_SECRET: existing.NEWSLETTER_UNSUBSCRIBE_SECRET || randomBytes(32).toString('hex'),
            VIBRESS_SETUP_TOKEN: existing.VIBRESS_SETUP_TOKEN || randomBytes(32).toString('hex'),
            BACKUP_SIGNING_KEY: existing.BACKUP_SIGNING_KEY || randomBytes(32).toString('hex'),
          };
          const lines = Object.entries(merged).map(([k, v]) => `${k}=${v}`);
          fs.writeFileSync(envPath, `${lines.join('\n')}\n`, { mode: 0o600 });
          fs.chmodSync(envPath, 0o600);
          emit({ ok: true, envPath, siteUrl }, `${t(locale, 'setupComplete')}: ${envPath}`);
          return EXIT_OK;
        });
      }

      case 'setup-token': {
        if (json) {
          console.error(t(locale, 'setupTokenNoJson'));
          return EXIT_USAGE;
        }
        if (!isInteractiveLocalTty()) {
          console.error(t(locale, 'setupTokenRequireTty'));
          return EXIT_USAGE;
        }
        const envPath = path.join(installDir, '.env');
        if (!isRegularNonSymlinkFile(envPath)) {
          console.error(`${t(locale, 'setupTokenNotFound')} ${installDir}`);
          return EXIT_PREFLIGHT;
        }
        const siteUrl = resolveEffectiveSiteUrl(installDir, undefined, explicitPort);
        const setupState = querySetupInstalledState(resolveProbeBase(installDir, siteUrl, explicitPort));
        if (setupState === 'complete') {
          console.log(t(locale, 'installSetupAlreadyComplete'));
          return EXIT_OK;
        }
        if (setupState !== 'incomplete') {
          console.error(t(locale, 'installSetupStatusUnknown'));
          return EXIT_PREFLIGHT;
        }
        const token = readSetupToken(installDir);
        if (!token) {
          console.error(`${t(locale, 'setupTokenMissing')} ${envPath}`);
          return EXIT_PREFLIGHT;
        }
        console.log(t(locale, 'installSetupKeyHeader'));
        console.log(token);
        return EXIT_OK;
      }

      case 'config': {
        const sub = positionals[1] ?? 'validate';
        const envPath = path.join(installDir, '.env');
        if (!fs.existsSync(envPath)) {
          throw new Error(`${t(locale, 'envNotFound')} ${envPath}`);
        }
        const env = parseEnvFile(fs.readFileSync(envPath, 'utf8'));
        if (sub === 'validate') {
          const required = ['SITE_URL', 'POSTGRES_PASSWORD', 'VIBRESS_ENCRYPTION_KEY'];
          const missing = required.filter((k) => !env[k]);
          emit({ valid: missing.length === 0, missing }, missing.length === 0 ? 'Configuration valid' : `Missing: ${missing.join(', ')}`);
          return missing.length === 0 ? EXIT_OK : EXIT_PREFLIGHT;
        }
        if (sub === 'get') {
          const key = positionals[2];
          if (!key || !Object.hasOwn(env, key)) return EXIT_USAGE;
          const masked = maskSecret(key, env[key] ?? '');
          emit({ key, value: masked }, `${key}=${masked}`);
          return EXIT_OK;
        }
        if (sub === 'set') {
          const key = positionals[2];
          const val = positionals[3];
          if (!key || val === undefined || !/^[A-Z0-9_]+$/.test(key) || /[\r\n\0]/.test(val)) return EXIT_USAGE;
          return withLock(installDir, 'config-set', () => {
            env[key] = val;
            const lines = Object.entries(env).map(([k, v]) => `${k}=${v}`);
            fs.writeFileSync(envPath, `${lines.join('\n')}\n`, { mode: 0o600 });
            fs.chmodSync(envPath, 0o600);
            emit({ ok: true, key }, `Updated ${key}`);
            return EXIT_OK;
          });
        }
        return EXIT_USAGE;
      }

      case 'start':
        return withLock(installDir, 'start', () => (runCompose(installDir, ['up', '-d']) === 0 ? EXIT_OK : EXIT_ERROR));
      case 'stop':
        return withLock(installDir, 'stop', () => (runCompose(installDir, ['stop']) === 0 ? EXIT_OK : EXIT_ERROR));
      case 'restart':
        return withLock(installDir, 'restart', () => (runCompose(installDir, ['restart']) === 0 ? EXIT_OK : EXIT_ERROR));
      case 'status': {
        const args = json ? ['ps', '--format', 'json'] : ['ps'];
        return runCompose(installDir, args) === 0 ? EXIT_OK : EXIT_ERROR;
      }
      case 'logs': {
        const args = ['logs', '--tail', String(values.tail ?? '100')];
        if (values.follow) args.push('-f');
        if (typeof values.service === 'string') args.push(values.service);
        return runCompose(installDir, args) === 0 ? EXIT_OK : EXIT_ERROR;
      }
      case 'backup': {
        return withLock(installDir, 'backup', () => {
          const script = path.join(installDir, 'scripts', 'backup.sh');
          if (!fs.existsSync(script)) throw new Error(`Missing ${script}`);
          execFileSync('bash', [script], { cwd: installDir, env: loadInstallEnv(installDir), stdio: 'inherit' });
          return EXIT_OK;
        });
      }
      case 'restore': {
        const deny = requireConfirmation(locale, yes, nonInteractive);
        if (deny !== null) return deny;
        const archive = positionals[1];
        if (!archive) return EXIT_USAGE;
        return withLock(installDir, 'restore', () => {
          const script = path.join(installDir, 'scripts', 'restore.sh');
          if (!fs.existsSync(script)) throw new Error(`Missing ${script}`);
          execFileSync('bash', [script, archive, '--confirm'], { cwd: installDir, env: loadInstallEnv(installDir), stdio: 'inherit' });
          return EXIT_OK;
        });
      }
      case 'rollback': {
        const deny = requireConfirmation(locale, yes, nonInteractive);
        if (deny !== null) return deny;
        return withLock(installDir, 'rollback', () => {
          const backupDir = path.join(installDir, 'backups');
          if (!fs.existsSync(backupDir)) throw new Error('No backups directory found for rollback');
          const archives = fs
            .readdirSync(backupDir)
            .filter((f) => f.endsWith('.sql.gz') && !f.startsWith('vibress_content_') && !f.startsWith('vibress_s3_'))
            .sort()
            .reverse();
          const latestArchive = archives[0];
          if (!latestArchive) throw new Error('No database backup archive (.sql.gz) available for rollback');
          const restoreArgs = [path.join(backupDir, latestArchive)];
          const tsMatch = /^vibress_backup_(\d{8}_\d{6})\.sql\.gz$/.exec(latestArchive);
          if (tsMatch) {
            const manifestPath = path.join(backupDir, `vibress_backup_manifest_${tsMatch[1]}.json`);
            if (fs.existsSync(manifestPath)) {
              restoreArgs.push('--manifest', manifestPath);
              const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
                content?: { backedUp?: boolean; file?: string };
              };
              if (manifest.content?.backedUp) {
                const contentFile = manifest.content.file;
                if (typeof contentFile !== 'string' || !contentFile || path.basename(contentFile) !== contentFile) {
                  throw new Error('Backup manifest references an invalid content archive name');
                }
                const contentPath = path.join(backupDir, contentFile);
                if (!fs.existsSync(contentPath)) {
                  throw new Error(`Backup manifest references missing content archive: ${contentFile}`);
                }
                restoreArgs.push('--with-content', contentPath);
              }
            }
          }
          restoreArgs.push('--confirm');
          const script = path.join(installDir, 'scripts', 'restore.sh');
          execFileSync('bash', [script, ...restoreArgs], {
            cwd: installDir,
            env: loadInstallEnv(installDir),
            stdio: 'inherit',
          });
          return EXIT_OK;
        });
      }
      case 'update': {
        if (typeof values.version === 'string') {
          console.error(t(locale, 'updateVersionUnsupported'));
          return EXIT_USAGE;
        }
        return withLock(installDir, 'update', () => {
          const backupScript = path.join(installDir, 'scripts', 'backup.sh');
          if (fs.existsSync(backupScript)) {
            execFileSync('bash', [backupScript], {
              cwd: installDir,
              env: loadInstallEnv(installDir),
              stdio: 'inherit',
            });
          }
          if (runCompose(installDir, ['pull']) !== 0) return EXIT_ERROR;
          if (runCompose(installDir, ['up', '-d']) !== 0) return EXIT_ERROR;
          return EXIT_OK;
        });
      }
      case 'install': {
        const requestedVersion = typeof values.version === 'string' ? values.version : undefined;
        const explicitRevision = typeof values.revision === 'string' ? values.revision : undefined;
        const explicitDigest = typeof values['descriptor-sha256'] === 'string' ? values['descriptor-sha256'] : undefined;
        const prepareOnly = Boolean(values['prepare-only']);
        const localInstaller = path.join(installDir, 'scripts', 'install.sh');
        const hasAnyOverride = Boolean(explicitRevision || explicitDigest);
        const hasPins = Boolean(requestedVersion || hasAnyOverride);

        // Mode A: backward-compatible local installer ONLY when --dir was explicitly provided and scripts/install.sh exists
        if (hasExplicitDir && !hasPins && !prepareOnly && isRegularNonSymlinkFile(localInstaller)) {
          if (isUnsafeInstallDir(installDir) && !yes) {
            console.error(t(locale, 'installUnsafeDirWarning'));
            return EXIT_USAGE;
          }
          return withLock(installDir, 'install', () => {
            const explicitSiteUrl = typeof values['site-url'] === 'string' ? values['site-url'] : undefined;
            if (explicitSiteUrl !== undefined && !isValidSiteUrl(explicitSiteUrl)) {
              console.error(t(locale, 'installInvalidSiteUrl'));
              return EXIT_USAGE;
            }
            const projectName = resolveComposeProjectName(installDir);
            const effectiveSiteUrl = resolveEffectiveSiteUrl(installDir, explicitSiteUrl, explicitPort);
            const args = [localInstaller, '--dir', installDir, '--site-url', effectiveSiteUrl];
            if (yes || nonInteractive) args.push('--non-interactive');
            execFileSync('bash', args, {
              cwd: installDir,
              env: { ...process.env, COMPOSE_PROJECT_NAME: projectName },
              stdio: 'inherit',
            });
            persistEnvKeys(installDir, {
              COMPOSE_PROJECT_NAME: projectName,
              ...(explicitPort ? { VIBRESS_PORT: explicitPort } : {}),
            }, true);
            const selectedPort = resolveGatewayPort(installDir, explicitPort);
            const finalSiteUrl = resolveEffectiveSiteUrl(installDir, explicitSiteUrl, selectedPort);
            const envPath = path.join(installDir, '.env');
            const envMap = isRegularNonSymlinkFile(envPath) ? parseEnvFile(fs.readFileSync(envPath, 'utf8')) : {};
            const detectedVersion = envMap.VIBRESS_VERSION?.trim() || undefined;
            return finalizeInstallation({
              installDir,
              locale,
              json,
              nonInteractive,
              projectName,
              selectedPort,
              effectiveSiteUrl: finalSiteUrl,
              coreVersion: detectedVersion,
              emit,
            });
          });
        }

        // Mode B: fresh-host verified installation via approved release records + bundled (or overridden) vibress/installer
        if (hasAnyOverride && (!explicitRevision || !explicitDigest)) {
          console.error(t(locale, 'installPartialPins'));
          return EXIT_USAGE;
        }

        let coreVersion: string;
        let revision: string;
        let descriptorSha256: string;

        if (explicitRevision && explicitDigest) {
          if (!requestedVersion) {
            console.error(t(locale, 'installPinsRequired'));
            return EXIT_USAGE;
          }
          coreVersion = requestedVersion;
          revision = explicitRevision;
          descriptorSha256 = explicitDigest;
        } else {
          const registry = loadReleaseRegistry();
          if (!registry) {
            console.error(t(locale, 'installRegistryInvalid'));
            return EXIT_PREFLIGHT;
          }
          const targetVersion = requestedVersion ?? registry.defaultVersion;
          if (targetVersion.length > 40 || !STABLE_SEMVER_RE.test(targetVersion)) {
            console.error(t(locale, 'installInvalidVersion'));
            return EXIT_USAGE;
          }
          const record = Object.hasOwn(registry.releases, targetVersion)
            ? registry.releases[targetVersion]
            : undefined;
          if (!record || record.version !== targetVersion) {
            console.error(`${t(locale, 'installReleaseUnapproved')}: ${targetVersion}`);
            return EXIT_USAGE;
          }
          if (record.revoked) {
            console.error(`${t(locale, 'installReleaseRevoked')}: ${targetVersion}`);
            return EXIT_PREFLIGHT;
          }
          coreVersion = record.version;
          revision = record.revision;
          descriptorSha256 = record.descriptorSha256;
        }

        if (coreVersion.length > 40 || !STABLE_SEMVER_RE.test(coreVersion)) {
          console.error(t(locale, 'installInvalidVersion'));
          return EXIT_USAGE;
        }
        if (!REVISION_RE.test(revision)) {
          console.error(t(locale, 'installInvalidRevision'));
          return EXIT_USAGE;
        }
        if (!SHA256_RE.test(descriptorSha256)) {
          console.error(t(locale, 'installInvalidDigest'));
          return EXIT_USAGE;
        }
        const siteUrl = typeof values['site-url'] === 'string' ? values['site-url'] : undefined;
        if (siteUrl !== undefined && !isValidSiteUrl(siteUrl)) {
          console.error(t(locale, 'installInvalidSiteUrl'));
          return EXIT_USAGE;
        }

        const installerDirOverride = typeof values['installer-dir'] === 'string'
          ? values['installer-dir']
          : process.env.VIBRESS_INSTALLER_DIR;
        let installerDir: string;
        if (installerDirOverride) {
          installerDir = path.resolve(installerDirOverride);
        } else {
          const bundled = resolveBundledInstallerDir();
          if (!bundled) {
            console.error(t(locale, 'installInstallerRequired'));
            return EXIT_PREFLIGHT;
          }
          if (!verifyBundledInstaller(bundled)) {
            console.error(t(locale, 'installInstallerTampered'));
            return EXIT_PREFLIGHT;
          }
          installerDir = bundled;
        }
        const prepareScript = path.join(installerDir, 'bin', 'vibress-prepare-install');
        if (!isRegularNonSymlinkFile(prepareScript)) {
          console.error(`${t(locale, 'installInstallerRequired')} (missing ${prepareScript})`);
          return EXIT_PREFLIGHT;
        }

        const explicitOutputParent = typeof values['output-parent'] === 'string'
          ? path.resolve(values['output-parent'])
          : undefined;
        if (prepareOnly && !explicitOutputParent) {
          console.error(t(locale, 'installOutputParentRequired'));
          return EXIT_USAGE;
        }
        if (explicitOutputParent !== undefined && !validatePrivateDirectory(explicitOutputParent)) {
          console.error(t(locale, 'installOutputParentInvalid'));
          return EXIT_PREFLIGHT;
        }

        if (!prepareOnly) {
          if (isUnsafeInstallDir(installDir) && !yes) {
            console.error(t(locale, 'installUnsafeDirWarning'));
            return EXIT_USAGE;
          }
          const deny = requireConfirmation(locale, yes || nonInteractive, nonInteractive, 'installConfirmPrompt', 'installConfirmRequired');
          if (deny !== null) return deny;
        }

        const hasExistingInstall =
          fs.existsSync(path.join(installDir, 'compose.dist.yml')) ||
          fs.existsSync(path.join(installDir, 'compose.prod.yml'));
        let selectedPort = resolveGatewayPort(installDir, explicitPort);
        if (!prepareOnly && !hasExistingInstall && !isPortAvailable(selectedPort)) {
          const alt = findNextAvailablePort(Number(selectedPort));
          if (isInteractiveLocalTty() && !nonInteractive && alt) {
            process.stderr.write(`${t(locale, 'installPortBusy')}: ${selectedPort}. ${t(locale, 'installPortPrompt')} [${alt}]: `);
            const buf = Buffer.alloc(32);
            const bytes = fs.readSync(0, buf, 0, buf.length, null);
            const input = buf.subarray(0, bytes).toString('utf8').trim();
            const chosen = input || alt;
            if (!isValidPort(chosen) || !isPortAvailable(chosen)) {
              console.error(`${t(locale, 'installPortBusy')}: ${chosen}. ${t(locale, 'installPortBusyHint')}`);
              return EXIT_PREFLIGHT;
            }
            selectedPort = chosen;
          } else {
            console.error(`${t(locale, 'installPortBusy')}: ${selectedPort}. ${t(locale, 'installPortBusyHint')}`);
            return EXIT_PREFLIGHT;
          }
        }

        let createdTempParent: string | null = null;
        const cleanupTemp = () => {
          if (createdTempParent) {
            try {
              fs.rmSync(createdTempParent, { recursive: true, force: true });
            } catch {
              // best-effort cleanup
            }
            createdTempParent = null;
          }
        };
        const onSigint = () => {
          cleanupTemp();
          process.exit(130);
        };
        const onSigterm = () => {
          cleanupTemp();
          process.exit(143);
        };
        process.once('SIGINT', onSigint);
        process.once('SIGTERM', onSigterm);

        try {
          const outputParent = explicitOutputParent ?? (() => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibress-install-'));
            fs.chmodSync(dir, 0o700);
            createdTempParent = dir;
            return dir;
          })();

          const prepareArgs = [
            prepareScript,
            '--dir', installDir,
            '--version', coreVersion,
            '--revision', revision,
            '--descriptor-sha256', descriptorSha256,
            '--output-parent', outputParent,
            '--lang', locale,
            '--bootstrap',
          ];

          const prepResult = spawnSync('bash', prepareArgs, {
            cwd: installerDir,
            stdio: ['ignore', 'pipe', 'inherit'],
            encoding: 'utf8',
          });
          if (prepResult.status !== 0) {
            return prepResult.status ?? EXIT_ERROR;
          }
          const bootstrapDir = (prepResult.stdout ?? '').trim();
          if (!bootstrapDir || !path.isAbsolute(bootstrapDir) || /[\r\n\0]/.test(bootstrapDir)) {
            console.error(t(locale, 'installBootstrapMissing'));
            return EXIT_ERROR;
          }
          if (!validatePrivateDirectory(bootstrapDir)) {
            console.error(t(locale, 'installOutputParentInvalid'));
            return EXIT_ERROR;
          }

          if (prepareOnly) {
            emit(
              {
                ok: true,
                mode: 'prepare-only',
                version: coreVersion,
                revision,
                descriptorSha256,
                installDir,
                bootstrapDir,
              },
              `${t(locale, 'installPreparedOnly')}: ${bootstrapDir}`,
            );
            return EXIT_OK;
          }

          const bootstrapScript = path.join(bootstrapDir, 'bootstrap-install.sh');
          if (!isRegularNonSymlinkFile(bootstrapScript)) {
            console.error(`${t(locale, 'installBootstrapMissing')}: ${bootstrapScript}`);
            return EXIT_ERROR;
          }

          ensureInstallDir(installDir);
          process.off('SIGINT', onSigint);
          process.off('SIGTERM', onSigterm);
          return withLock(installDir, 'install', () => {
            const projectName = resolveComposeProjectName(installDir);
            const effectiveSiteUrl = resolveEffectiveSiteUrl(installDir, siteUrl, selectedPort);
            const coreArgs = [
              bootstrapScript,
              '--dir', installDir,
              '--bundle-dir', bootstrapDir,
              '--version', coreVersion,
              '--site-url', effectiveSiteUrl,
            ];
            if (yes || nonInteractive) coreArgs.push('--non-interactive');
            const runResult = spawnSync('bash', coreArgs, {
              cwd: installDir,
              env: { ...process.env, VIBRESS_PORT: selectedPort, COMPOSE_PROJECT_NAME: projectName },
              stdio: 'inherit',
            });
            if (runResult.status !== 0) {
              return runResult.status ?? EXIT_ERROR;
            }
            persistEnvKeys(installDir, {
              COMPOSE_PROJECT_NAME: projectName,
              VIBRESS_PORT: selectedPort,
            }, true);

            return finalizeInstallation({
              installDir,
              locale,
              json,
              nonInteractive,
              projectName,
              selectedPort,
              effectiveSiteUrl,
              coreVersion,
              revision,
              emit,
            });
          }, cleanupTemp);
        } finally {
          process.off('SIGINT', onSigint);
          process.off('SIGTERM', onSigterm);
          cleanupTemp();
        }
      }
      case 'uninstall': {
        const deny = requireConfirmation(locale, yes, nonInteractive);
        if (deny !== null) return deny;
        return withLock(installDir, 'uninstall', () => {
          const purge = Boolean(values['purge-data']);
          const args = purge ? ['down', '--volumes', '--remove-orphans'] : ['down', '--remove-orphans'];
          const code = runCompose(installDir, args);
          if (code !== 0) return EXIT_ERROR;
          emit(
            { ok: true, purgedData: purge },
            t(locale, purge ? 'uninstallPurged' : 'uninstallPreserved'),
          );
          return EXIT_OK;
        });
      }
      default:
        console.error(`${t(locale, 'unknownCommand')}: ${command}`);
        return EXIT_USAGE;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.startsWith('LOCK_CONTENTION:')) {
      console.error(`${t(locale, 'lockHeld')} (${message.slice('LOCK_CONTENTION:'.length)})`);
      return EXIT_LOCK;
    }
    console.error(message);
    return EXIT_ERROR;
  }
}

function isMainModule(metaUrl: string, entryArg: string | undefined): boolean {
  if (!entryArg) return false;
  try {
    return metaUrl === pathToFileURL(fs.realpathSync(entryArg)).href;
  } catch {
    return metaUrl === pathToFileURL(path.resolve(entryArg)).href;
  }
}

if (isMainModule(import.meta.url, process.argv[1])) {
  process.exitCode = runCli(process.argv.slice(2));
}
