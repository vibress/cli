# @vibress/cli

Official operator CLI for installing and managing self-hosted [Vibress](https://github.com/vibress/vibress) deployments.

أداة سطر الأوامر الرسمية لتثبيت وإدارة نشرات [Vibress](https://github.com/vibress/vibress) المستضافة ذاتيًا.

> **Pre-publication notice:** `@vibress/cli` is not yet published to npmjs.com. Distribution is prepared for owner authorization via OIDC Trusted Publishing. `PRODUCTION_NO_GO` and `RISK_ACCEPTANCE_NONE` remain in force until release gates are formally satisfied.

## Requirements

- **Node.js** `>= 24.0.0`
- **Linux** (`amd64` / `arm64`) for production installations (`darwin` supported for local checks)
- **Docker Engine >= 24** and **Docker Compose v2+** for service lifecycle commands
- For fresh-host verified installation via `vibress install`: `bash`, `curl`, `cosign` (`v2.x` or `v3.x`), `jq`, `python3` (`>= 3.11`), and GNU coreutils (the canonical `vibress/installer` helper scripts are bundled and SHA-256 verified automatically — no manual clone required)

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
# Install the default approved Core release (interactive confirmation on TTY)
vibress install

# Install an explicit approved Core version in Arabic
vibress install --version 0.2.1 --lang ar

# Non-interactive explicit directory & site URL
vibress install --dir /opt/vibress --version 0.2.1 --site-url https://cms.example.org --non-interactive

# Prepare & verify only (no installer execution)
vibress install --dir /opt/vibress --version 0.2.1 --output-parent "$HOME/vibress-staging" --prepare-only
```

Advanced operators may still override `--revision`, `--descriptor-sha256` (both required together), and/or `--installer-dir`. Every fresh-host installation preserves mandatory Cosign signature verification, checksum validation, and immutable OCI image digests.

When `--dir` already contains a local `scripts/install.sh` and no pins are passed, `vibress install` invokes it for backward compatibility.

### Operator commands

- `version` (or `--version` / `-v`) — show `@vibress/cli` version (independent of Core version), Node.js version, OS, and architecture
- `doctor` — verify host prerequisites, Docker, Compose, memory, disk (including ancestor path on fresh hosts), and config
- `setup` — create missing `--dir` and generate `0600` `.env` secrets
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
