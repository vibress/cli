# CLI distribution contract — proposed

The Core [CLI package](https://github.com/vibress/vibress/blob/32eafda0399baa9ba8ba63ce19ca1f2a0d0c7ebc/packages/cli/package.json) is named `@vibress/cli`, `private: true`, with `vibress` as the binary entrypoint. The current early-development Core alignment target is version `0.2.0` (historical pinned reference above used `1.2.0` candidate metadata). This is candidate metadata, not an available package. The package implementation stays in Core.

## SemVer reset from legacy `1.2.0-rc.*`

Core and `@vibress/cli` intentionally reset from legacy pre-GA `1.2.0-rc.*` candidate versioning to the `0.x` early-development SemVer line (`0.2.0`). Historical published releases (such as `v1.1.0` and `v1.2.0-rc.1`) remain immutable historical records and must not be re-labeled or disguised as `0.2.0`. Because standard SemVer sorters consider `1.x` numerically greater than `0.2.0`, tooling and operators must pin explicit versions and digests rather than relying on unpinned "latest" SemVer auto-selection. Public publication remains frozen until explicitly authorized.

## Distribution decisions

Evaluate a Core-built versioned archive or npm package, or a self-contained executable if justified. Prefer the smallest supported approach. Do not make the Core package public, change its name, or claim `npm install -g @vibress/cli` works without the owner's decision and verification. Node.js requirements must be documented unless a tested self-contained distribution removes them.

A published CLI must be bound to an authorized Core revision and supported deployment format; validate its provenance, artifact integrity, executable entrypoint, permissions, dependency isolation and supported platform matrix. Installer and CLI must share Core's existing operational contracts rather than implement duplicate migration, backup or restore paths.

## Verification gates

Check fresh installation of the CLI distribution on a clean environment, version/help/exit codes, all supported commands, upgrade compatibility, destructive confirmations and secret redaction. Verify real release artifacts on both Linux architectures, with macOS support only if demonstrated. Public package publishing and signing are separately authorized.

No executable or npm release is supplied by this foundation.

## Initial delivery direction

Prefer a versioned Core-built archive containing the compiled CLI and its
package metadata, with a thin launcher that invokes the actual entrypoint.
Do not bundle or download a separate Node.js runtime in the initial slice.
See [delivery and acceptance](DELIVERY.md) and [العربية](DELIVERY.ar.md).
The artifact format and signature binding require agreement with the Core
release owner before implementation of public distribution.

## Stripe-free deployment compatibility & Core packaging authority

- **Single Core implementation & packaging authority:** `packages/cli` and `scripts/package-cli.py` in Core (`vibress/vibress`) remain the sole authoritative CLI implementation and deterministic archive builder until the publication freeze is explicitly lifted. Core's `package.json` and `packages/cli/package.json` versions must match the exact release tag (for example, `0.2.0` for `v0.2.0`; legacy pre-reset candidates used `1.2.0-rc.*`) before cutting a signed release.
- **Stripe-free installation compatibility:** Operator CLI workflows (`version`, `doctor`, `status`, `backup`, `restore`, `update`) operate against standard Stripe-free Core installations without requiring or injecting synthetic Stripe credentials (`STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET`).

## Official npm publication (OIDC Trusted Publishing — pre-authorization)

The `packages/cli` package is prepared for official public distribution as `@vibress/cli` via `.github/workflows/publish-npm.yml`.

- **Current registry status:** `@vibress/cli` returns HTTP `404` on `https://registry.npmjs.org/@vibress%2fcli` (unclaimed / unpublished).
- **No permanent npm tokens:** Publishing uses GitHub Actions OIDC Trusted Publishing (`id-token: write`) with automatic provenance attestations. Direct `publish` requires `npm >= 11.5.1`; `dist-tag` promotion (`action: promote`) requires `npm >= 11.21.0` (or `>= 12.2.0`) **and** explicit `Allow npm dist-tag` opt-in on npmjs.com Trusted Publisher settings (disabled by default).
- **Approved commit & digest binding:** `.github/workflows/publish-npm.yml` requires `refs/heads/main`, an exact `approved_commit_sha` (verified on `origin/main`), and (for live publish) an explicit `expected_tarball_sha256` verified against both the `verify` job output and downloaded tarball. Registry checks distinguish confirmed `E404` absence from transient registry/network failures (failing closed on non-404 errors).
- **Revocation & authorization semantics:** `packages/cli/releases.json` contains static owner-reviewed `revoked` flags only. **Automatic live revocation detection is NOT implemented.** Operators must confirm current release authorization and non-revocation from an independent owner-approved record before production deployment.
- **First-publication behavior:** On a brand-new npm package, **npm automatically assigns `latest` in addition to any `--tag` passed** (e.g. `--tag next` does *not* prevent `latest` from pointing to the very first published version, and `latest` cannot be deleted). Therefore, the initial publication must be knowingly performed by the Project Owner before attaching the Trusted Publisher.
- **Separated `publish` and `promote` actions:** `.github/workflows/publish-npm.yml` enforces `action: publish` (rejects any version that already exists on npm because published versions are immutable) separately from `action: promote` (runs `npm dist-tag add` on an already-published version only). Both default to `dist_tag: next` and `dry_run: true`, require the protected `npm-publish` GitHub Environment, block pre-release promotion to `latest`, and require `confirm_promote_latest=PROMOTE_LATEST_<version>` for `latest`.
- **Standalone install & bundled verified installer:** `packages/cli/installer/` bundles pinned `vibress/installer` helpers (`23913710cceec770174ee8cf7d2907746931e725`) verified via SHA-256 against `installer/VENDORED_FROM.json` before execution. `packages/cli/releases.json` pins explicitly approved `0.x` Core release records (`0.2.1` default, `0.2.0`), rejecting legacy `1.x`, unapproved, revoked, or unpinned `latest` requests while preserving explicit `--revision`/`--descriptor-sha256`/`--installer-dir` overrides.
- **Governance status:** `PRODUCTION_NO_GO`, `RISK_ACCEPTANCE_NONE`, and all existing feature holds remain in force until formally authorized by the Project Owner. No npm publication or release tag is authorized by this document.
