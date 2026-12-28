import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface DoctorCheck {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  platform: string;
  arch: string;
  nodeVersion: string;
  checks: DoctorCheck[];
}

function tryExec(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    return null;
  }
}

function installHint(platform: string, tool: string): string {
  if (platform === 'darwin') {
    if (tool === 'docker') return 'install and start Docker Desktop (https://www.docker.com/products/docker-desktop/)';
    if (tool === 'cosign') return 'brew install cosign';
    if (tool === 'jq') return 'brew install jq';
    if (tool === 'python3') return 'brew install python@3.11';
    return `brew install ${tool}`;
  }
  return `install ${tool} using your system package manager`;
}

export function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    result[key] = val;
  }
  return result;
}

export function runDoctor(installDir: string): DoctorReport {
  const checks: DoctorCheck[] = [];
  const platform = process.platform;
  const arch = process.arch;

  checks.push({
    name: 'platform',
    status: (platform === 'linux' || platform === 'darwin') && (arch === 'x64' || arch === 'arm64') ? 'pass' : 'fail',
    detail: `${platform}/${arch}`,
  });

  const major = Number(process.versions.node.split('.')[0]);
  checks.push({
    name: 'node',
    status: major >= 24 ? 'pass' : 'fail',
    detail: process.version,
  });

  const npmVer = tryExec('npm', ['--version']);
  checks.push({
    name: 'npm',
    status: npmVer ? 'pass' : 'warn',
    detail: npmVer ? `npm ${npmVer}` : 'npm not found',
  });

  const dockerVer = tryExec('docker', ['--version']);
  checks.push({
    name: 'docker',
    status: dockerVer ? 'pass' : 'fail',
    detail: dockerVer ?? `docker not found (${installHint(platform, 'docker')})`,
  });

  const composeVer = tryExec('docker', ['compose', 'version']);
  checks.push({
    name: 'docker-compose',
    status: composeVer ? 'pass' : 'fail',
    detail: composeVer ?? `docker compose v2 not found (${installHint(platform, 'docker')})`,
  });

  if (dockerVer) {
    const engineVer = tryExec('docker', ['info', '--format', '{{.ServerVersion}}']);
    const engineMajor = engineVer ? Number(engineVer.split('.')[0]) : 0;
    checks.push({
      name: 'docker-engine',
      status: engineVer && engineMajor >= 24 ? 'pass' : 'fail',
      detail: engineVer
        ? `Docker Engine ${engineVer}`
        : `docker daemon unreachable (${platform === 'darwin' ? 'ensure Docker Desktop is running' : 'start Docker Engine'})`,
    });
  }

  const cosignOut = tryExec('cosign', ['version']);
  const cosignMatch = cosignOut ? /^GitVersion:\s*(v([23])\.\d+\.\d+(?:[+-].*)?)$/m.exec(cosignOut) : null;
  checks.push({
    name: 'cosign',
    status: cosignMatch ? 'pass' : cosignOut ? 'fail' : 'warn',
    detail: cosignMatch
      ? `cosign ${cosignMatch[1]}`
      : cosignOut
        ? `unsupported cosign version (${installHint(platform, 'cosign')}; requires v2.x or v3.x)`
        : `cosign not found — required for verified install (${installHint(platform, 'cosign')})`,
  });

  const jqVer = tryExec('jq', ['--version']);
  checks.push({
    name: 'jq',
    status: jqVer ? 'pass' : 'warn',
    detail: jqVer ?? `jq not found — required for verified install (${installHint(platform, 'jq')})`,
  });

  const curlVer = tryExec('curl', ['--version']);
  checks.push({
    name: 'curl',
    status: curlVer ? 'pass' : 'warn',
    detail: curlVer ? (curlVer.split('\n')[0] ?? 'curl present') : `curl not found (${installHint(platform, 'curl')})`,
  });

  const sha256Tool = tryExec('sha256sum', ['--version'])
    ? 'sha256sum'
    : tryExec('shasum', ['--version'])
      ? 'shasum -a 256'
      : null;
  checks.push({
    name: 'sha256',
    status: sha256Tool ? 'pass' : 'warn',
    detail: sha256Tool ?? 'neither sha256sum nor shasum found',
  });

  const pyVer = tryExec('python3', ['-c', 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}.{sys.version_info[2]}")']);
  const pyParts = pyVer ? pyVer.split('.').map(Number) : [];
  const pyOk = (pyParts[0] ?? 0) > 3 || ((pyParts[0] ?? 0) === 3 && (pyParts[1] ?? 0) >= 11);
  checks.push({
    name: 'python3',
    status: pyOk ? 'pass' : 'warn',
    detail: pyVer
      ? (pyOk ? `Python ${pyVer}` : `Python ${pyVer} (< 3.11 required for verified bootstrap; ${installHint(platform, 'python3')})`)
      : `python3 not found — required for verified bootstrap (${installHint(platform, 'python3')})`,
  });

  const totalMemGb = os.totalmem() / (1024 ** 3);
  checks.push({
    name: 'memory',
    status: totalMemGb >= 3.5 ? 'pass' : totalMemGb >= 1.8 ? 'warn' : 'fail',
    detail: `${totalMemGb.toFixed(1)} GiB total`,
  });

  try {
    let probePath = installDir;
    while (!fs.existsSync(probePath) && path.dirname(probePath) !== probePath) {
      probePath = path.dirname(probePath);
    }
    const stat = fs.statfsSync(probePath);
    const freeGb = (Number(stat.bavail) * Number(stat.bsize)) / (1024 ** 3);
    checks.push({
      name: 'disk',
      status: freeGb >= 20 ? 'pass' : freeGb >= 5 ? 'warn' : 'fail',
      detail: `${freeGb.toFixed(1)} GiB available${probePath !== installDir ? ` (via ${probePath})` : ''}`,
    });
  } catch {
    checks.push({ name: 'disk', status: 'warn', detail: 'unable to statfs install directory' });
  }

  const distPath = path.join(installDir, 'compose.dist.yml');
  const prodPath = path.join(installDir, 'compose.prod.yml');
  const hasDist = fs.existsSync(distPath);
  const hasProd = fs.existsSync(prodPath);
  checks.push({
    name: 'compose-file',
    status: hasDist || hasProd ? 'pass' : 'warn',
    detail: hasDist && hasProd
      ? 'compose.dist.yml and compose.prod.yml present'
      : hasDist
        ? 'compose.dist.yml present'
        : hasProd
          ? 'compose.prod.yml present'
          : 'compose.dist.yml or compose.prod.yml not found in installDir',
  });

  const envPath = path.join(installDir, '.env');
  if (fs.existsSync(envPath)) {
    const mode = fs.statSync(envPath).mode & 0o777;
    const env = parseEnvFile(fs.readFileSync(envPath, 'utf8'));
    const required = ['POSTGRES_PASSWORD', 'VIBRESS_ENCRYPTION_KEY', 'SITE_URL'];
    const missing = required.filter((k) => !env[k]);
    checks.push({
      name: 'env-config',
      status: missing.length === 0 ? ((mode & 0o077) === 0 ? 'pass' : 'warn') : 'fail',
      detail:
        missing.length > 0
          ? `missing required keys: ${missing.join(', ')}`
          : `configured (mode ${mode.toString(8)})`,
    });
  } else {
    checks.push({ name: 'env-config', status: 'warn', detail: '.env not yet created (run vibress setup)' });
  }

  const ok = checks.every((c) => c.status !== 'fail');
  return { ok, platform, arch, nodeVersion: process.version, checks };
}
