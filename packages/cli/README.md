# @vibress/cli

Official operator CLI for installing and managing self-hosted [Vibress](https://github.com/vibress/vibress) deployments.

أداة سطر الأوامر الرسمية لتثبيت وإدارة نشرات [Vibress](https://github.com/vibress/vibress) المستضافة ذاتيًا.

> **Status:** `@vibress/cli@0.2.2` fixes first-install URL/origin defaults (`http://localhost:7777` matching the gateway port instead of `8080`), waits for application readiness, prints website & admin setup URLs, and adds `vibress setup-token` for secure interactive local retrieval of `VIBRESS_SETUP_TOKEN`. `PRODUCTION_NO_GO` and `RISK_ACCEPTANCE_NONE` remain in force.

## Requirements

- **Node.js** `>= 24.0.0`
- **Linux or macOS** (`amd64` / `arm64`) — uses **Docker Engine >= 24** on Linux or **Docker Desktop** on macOS, with **Docker Compose v2+**
- For fresh-host verified installation via `vibress install`: `bash`, `curl`, `cosign` (`v2.x` or `v3.x`), `jq`, `python3` (`>= 3.11`), and `sha256sum` or `shasum` (on macOS: `brew install cosign jq`) — canonical `vibress/installer` helpers are bundled and SHA-256 verified automatically

- **Default installation directory:** `~/vibress-instance` (never installs into `$HOME` or an existing git repository without explicit confirmation).
- **Default local URL:** `http://localhost:7777` (Admin setup: `http://localhost:7777/admin/setup`).
- **Multi-instance isolation:** Each installation persists a unique `COMPOSE_PROJECT_NAME` and custom `VIBRESS_PORT` in `.env` (`0600`), keeping Postgres, Redis, content volumes, networks, and containers isolated.
- **Setup key security:** Displayed after fresh install **only** in an interactive local terminal when `/api/setup/v1/status` confirms setup is incomplete. Retrieve later with `vibress setup-token --dir ~/vibress-instance` (refuses `--json`, non-TTY, and CI).

## Installation & Usage

```sh
npm install -g @vibress/cli@next
vibress --version
vibress --help
```

Or run directly with `npx`:

```sh
npx @vibress/cli@next version --json
```

### Standalone fresh-host installation

`@vibress/cli` bundles verified `vibress/installer` helpers (pinned in `installer/VENDORED_FROM.json` and SHA-256 checked before execution) and approved early-development `0.x` Core release records (`releases.json`). Legacy `1.x` candidates and unpinned `latest` selection are rejected.

```sh
# Install the default approved Core release into ~/vibress-instance (interactive confirmation on TTY)
vibress install

# Install an explicit approved Core version in Arabic
vibress install --version 0.2.1 --lang ar

# Non-interactive explicit directory, custom port & site URL (persists unique COMPOSE_PROJECT_NAME)
vibress install --dir /opt/vibress --port 7791 --site-url https://cms.example.org --non-interactive --yes

# Prepare & verify only (no installer execution)
vibress install --dir /opt/vibress --version 0.2.1 --output-parent "$HOME/vibress-staging" --prepare-only
```

Advanced operators may still override `--revision`, `--descriptor-sha256` (both required together), and/or `--installer-dir`. Every fresh-host installation preserves mandatory Cosign signature verification, checksum validation, and immutable OCI image digests.

When `--dir` already contains a local `scripts/install.sh` and no pins are passed, `vibress install` invokes it for backward compatibility.

### Operator commands

- `version` (or `--version` / `-v`) — show `@vibress/cli` version (independent of Core version), Node.js version, OS, and architecture
- `doctor` — verify host prerequisites, Docker, Compose, memory, disk (including ancestor path on fresh hosts), and config
- `setup` — create missing `--dir` and generate `0600` `.env` secrets (defaults to `http://localhost:${VIBRESS_PORT:-7777}`)
- `setup-token` — display existing `VIBRESS_SETUP_TOKEN` in an interactive local terminal only when setup is incomplete (refuses `--json`, non-TTY, and CI)
- `start` / `stop` / `restart` / `status` / `logs` — manage Docker Compose services
- `backup` / `restore` / `rollback` / `update` — backup, restore, rollback (DB archives only + manifest/content verification), and pre-backup updates
- `config get|set|validate` — inspect (with secret redaction), update, or validate `.env`
- `uninstall` — stop stack and preserve volumes unless `--purge-data` is passed

### Arabic and English

Pass `--lang ar` (or `--locale ar`, or set `VIBRESS_LOCALE=ar` / `LANG=ar_SA.UTF-8`).

### Exit codes

- `0` — success
- `1` — runtime or verification failure
- `2` — invalid arguments, unapproved version, or missing confirmation
- `3` — operation lock contention (`.vibress.lock`)
- `4` — preflight, prerequisite, or installer integrity failure

## License

MIT — see [LICENSE](LICENSE).

## Links

- CLI repository: https://github.com/vibress/cli
- Core repository: https://github.com/vibress/vibress
- Installer repository: https://github.com/vibress/installer
- Security policy: https://github.com/vibress/cli/blob/main/SECURITY.md
