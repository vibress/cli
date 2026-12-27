# @vibress/cli

Official operator CLI for installing and managing self-hosted [Vibress](https://github.com/vibress/vibress) deployments.

أداة سطر الأوامر الرسمية لتثبيت وإدارة نشرات [Vibress](https://github.com/vibress/vibress) المستضافة ذاتيًا.

> **Pre-publication notice:** Package distribution is prepared for owner authorization and trusted publishing. Verify the exact published version, provenance attestation, and release authorization before production use. Current governance preserves `PRODUCTION_NO_GO` and `RISK_ACCEPTANCE_NONE` until release gates are formally satisfied.

## Requirements

- **Node.js** `>= 24.0.0`
- **Linux** (`amd64` / `arm64`) for production installations (`darwin` supported for local checks)
- **Docker Engine >= 24** and **Docker Compose v2+** for service lifecycle commands
- For fresh-host verified installation via `vibress install`: a reviewed checkout of [`vibress/installer`](https://github.com/vibress/installer) plus `bash`, `curl`, `cosign` (`v2.x` or `v3.x`), `jq`, `python3` (`>= 3.11`), and GNU coreutils

## Usage

Run directly with `npx` or install globally (once published):

```sh
npx @vibress/cli version --json
npm install -g @vibress/cli
vibress --version
vibress --help
```

### Independent CLI and Core versioning

`@vibress/cli` is versioned independently from Vibress Core releases. Always pass explicit Core release pins to `vibress install` — never rely on unpinned `latest` selection.

### Fresh-host verified installation

`vibress install` integrates the existing trusted `vibress/installer` helpers (`bin/vibress-prepare-install --bootstrap`) to verify Cosign signatures, checksums, release metadata, and immutable Core bundle digests before invoking the Core installer:

```sh
# Prepare only (preflight + download + Cosign verification + bootstrap copy, no execution)
vibress install \
  --dir /opt/vibress \
  --version "$APPROVED_CORE_VERSION" \
  --revision "$APPROVED_CORE_REVISION" \
  --descriptor-sha256 "$APPROVED_DESCRIPTOR_SHA256" \
  --installer-dir /path/to/vibress-installer \
  --output-parent "$HOME/vibress-release-staging" \
  --prepare-only

# Full verified installation (non-interactive)
vibress install \
  --dir /opt/vibress \
  --version "$APPROVED_CORE_VERSION" \
  --revision "$APPROVED_CORE_REVISION" \
  --descriptor-sha256 "$APPROVED_DESCRIPTOR_SHA256" \
  --installer-dir /path/to/vibress-installer \
  --site-url https://cms.example.org \
  --non-interactive
```

When `--dir` already contains a Core `scripts/install.sh` and no release pins are passed, `vibress install` invokes the existing local installer for backward compatibility.

### Operator commands

- `version` (or `--version` / `-v`) — show CLI version, Node.js version, OS, and architecture
- `doctor` — check host prerequisites, Docker, Compose, memory, disk, and config
- `setup` — generate secure `0600` `.env` secrets and validate configuration
- `start` / `stop` / `restart` / `status` / `logs` — manage Docker Compose services
- `backup` / `restore` / `rollback` / `update` — backup, restore, rollback (DB archives only + manifest/content verification), and safe pre-backup updates
- `config get|set|validate` — inspect (with secret redaction), update, or validate `.env`
- `uninstall` — stop stack and preserve volumes unless `--purge-data` is passed

### Arabic and English

Pass `--lang ar` (or `--locale ar`, or set `VIBRESS_LOCALE=ar` / `LANG=ar_SA.UTF-8`):

```sh
vibress doctor --dir /opt/vibress --lang ar
```

### Exit codes

- `0` — success
- `1` — runtime or verification failure
- `2` — invalid arguments or missing confirmation
- `3` — operation lock contention (`.vibress.lock`)
- `4` — preflight / prerequisite check failure

## License

MIT — see [LICENSE](LICENSE).

## Links

- CLI repository: https://github.com/vibress/cli
- Core repository: https://github.com/vibress/vibress
- Installer repository: https://github.com/vibress/installer
- Security policy: https://github.com/vibress/cli/blob/main/SECURITY.md
