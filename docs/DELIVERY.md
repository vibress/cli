# Operator CLI delivery and acceptance — proposal

## Verified candidate facts

Reviewed Core PR #246 revision `32eafda0399baa9ba8ba63ce19ca1f2a0d0c7ebc`.
The package is `@vibress/cli`, version `1.2.0`, marked private, ESM,
and declares `vibress: ./dist/cli.js`. Its TypeScript build targets ES2023,
and the entrypoint imports Node built-ins and sibling modules. The package
declares no runtime npm dependencies. This is a source review, not a published
package or proof that a built artifact is dependency-free.

The current CLI resolves its deployment directory from `--dir` or the working
directory. Several operations require the deployment's Compose file and
scripts. A CLI package alone is not a Vibress installation.

## Proposed minimal distribution

1. Core builds the CLI from the authorized release source and tests it.
2. Core produces an allowlisted, versioned archive containing the compiled
   runtime modules, ESM package metadata, applicable notices and a file manifest.
   No source clone, compiler, workspace dependency or dev dependency should be
   required on the user's host. Do not package secrets or local installation data.
3. Bind the archive digest, version, revision and CLI entrypoint to authenticated
   release metadata accepted by the Core release owner. Do not trust an unsigned
   checksum beside a download or assume the existing release descriptor covers
   the CLI archive. Coordinate additive metadata changes with Core; no changes
   to Core are made by this repository.
4. Verify the artifact before extracting into a private staging location.
   Validate the archive allowlist and reject unsafe paths, links, special files,
   duplicate entries, missing files and oversized content. Verify the actual
   entrypoint and runtime support before activation.
5. Install into a user-owned, versioned path and expose a thin launcher
   invoking the real entrypoint through a supported Node.js executable.
   Do not overwrite an unrelated executable named vibress. Keep previous
   versions and deployment configuration intact. Activation and cleanup must
   be recoverable; CLI rollback is not database rollback.

The initial proposal requires an existing supported Node.js 24 runtime.
A Node-free operator experience is a later design option requiring its own
runtime distribution, updates, architecture and security checks. Installer
preparation remains Node-free. No npm publish, package visibility change,
automatic system package installation or runtime bundling is authorized.

## Compatibility gaps to verify with Core

- The candidate dispatch guard compares import.meta.url with a file URL
  derived from process.argv[1]. Verify direct invocation, paths with spaces,
  launcher invocation and symlink/npm-bin behavior on the packaged artifact;
  do not assume an npm symlink runs the command correctly.
- The candidate install command requires an existing scripts/install.sh.
  It must not be advertised as a standalone bootstrap for a blank host.
- The candidate update command invokes backup when present, then Compose pull
  and up. With digest-pinned Compose this does not itself select or authorize
  a new release. Document only the behavior verified for the supported version;
  coordinate verified update and migration behavior with Core.
- Use explicit deployment directories in examples. Never infer a deployment
  from the CLI binary location or a user's unrelated working directory.

## Acceptance matrix

Before claiming distribution availability, retain exact release source and
artifact digests, clean-host Linux AMD64 and ARM64 evidence, and the following:

| Area | Required evidence |
| --- | --- |
| Integrity | Missing, tampered, revoked or mismatched artifact is rejected before execution |
| Packaging | Complete allowlisted ESM runtime, correct notices, no dev dependencies or secrets |
| Launcher | Actual entrypoint runs; version/help/JSON/exit codes; spaced paths; collision rejection |
| Compatibility | Supported Node version, deployment version, explicit dir, both architecture tests |
| Operations | All advertised commands on disposable real services, including backup/restore and update semantics |
| Safety | Concurrent operations, secrets, confirmations, interruption recovery, data preservation |
| Lifecycle | Repeat install, CLI version switch, rollback and removal without damaging deployment |

Run existing Core CLI tests as part of the authorized artifact build and
retain clean-host distribution tests separately. A synthetic fixture or source
review does not satisfy these acceptance gates.

No compatible signed CLI archive has been confirmed published. This document
does not provide a public download or installation command.

[العربية](DELIVERY.ar.md) · [Distribution scope](DISTRIBUTION.md)
