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
