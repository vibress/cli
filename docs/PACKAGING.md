# CLI packaging and local staging — preview

The packaging helper is an engineering tool, not a release publisher or an
installer for Vibress Core. The executable implementation remains in Core.
See [delivery and acceptance](DELIVERY.md) for the release gates.

## Build-side preparation

Use a reviewed, isolated Core checkout at the intended release revision. Run
Core's actual CLI build and tests with its locked toolchain first. Python 3.11+
(standard library) and Git are required for packaging on Linux. Do not reuse
ignored build output from another checkout or revision. The helper checks the
Git revision and clean tracked/untracked source tree, but cannot establish the
provenance of ignored compiled bytes. The release pipeline must do that.

From a reviewed copy of this repository, supply the independently verified
source version and revision, and a new output file outside Core:

```sh
python3 -B scripts/cli_distribution.py pack \
  --core "$CORE_CHECKOUT" --version "$CLI_VERSION" \
  --revision "$CORE_REVISION" --output "$NEW_ARCHIVE"
```

The deterministic ZIP contains the Core license, original package.json, four
expected compiled modules and a version/revision/file digest manifest. It omits
source, declarations, workspace tooling, and dependency directories. A changed
runtime inventory or package dependency contract is rejected, not silently
ignored. The printed SHA-256 is build evidence only, not a release approval.
Core must bind that digest and the source revision to authenticated current
release metadata before operators may trust a published artifact.

## Operator-side staging

Use a trusted Linux host and a reviewed copy of this helper, with Python 3.11+
for staging and a supported Node.js 24+ runtime and Bash for invocation. Obtain
the exact archive digest, version and revision from an independently authenticated
current approval. Confirm that it has not been revoked. This helper accepts a
local archive; it does not download it or independently validate the release
signature, trust authority, or revocation. No approved published CLI artifact
has been confirmed.

```sh
mkdir -m 700 "$NEW_PRIVATE_PARENT"
python3 -B scripts/cli_distribution.py stage \
  --archive "$APPROVED_ARCHIVE" --version "$APPROVED_VERSION" \
  --revision "$APPROVED_REVISION" \
  --approved-sha256 "$APPROVED_ARCHIVE_SHA256" \
  --output-parent "$NEW_PRIVATE_PARENT"
```

Use a fresh private parent, or an existing absolute caller-owned private
parent with trusted ancestors. The archive is read once (16 MiB limit), hashed
before ZIP parsing, and checked against an exact seven-entry allowlist and the
manifest. The helper rejects duplicate names, unsafe file types, unexpected
paths, compression, oversized members, and mismatched identities or hashes.
It writes verified bytes into a new private versioned directory, creates a
receipt and a thin executable launcher, and prints that directory. It never
runs downloaded code, overwrites an existing installation, modifies PATH, or
creates a global symlink. A failed write cleans only its own staging directory.
Use the printed directory as `STAGED_CLI` after independently confirming the
release is authorized. The local path and its ancestors, Python, Bash, Node,
PATH and runtime environment must be trusted by the operator. Files remain
writable by their owner; recheck the approved artifact if local integrity is in
doubt. The receipt is not a signature.

## Invocation and remaining gaps

The launcher forwards arguments and exit codes to Core's actual ESM entrypoint.
Invoke the file directly (not a symlink). A **future** approved artifact can be
smoke-tested with `"$STAGED_CLI/bin/vibress" version --json` before activation;
verify the version in the output, not just the exit code. Use explicit `--dir`
for operational commands. No system-wide install or release switch is performed.
CLI staging is not a database or deployment upgrade.

Candidate Core's `import.meta.url === file://${process.argv[1]}` dispatch guard
can fail on URL-encoded filesystem paths (such as spaces). The launcher safely
forwards spaced arguments, but it does not patch the Core entrypoint. Actual
Core CLI smoke tests on ordinary and spaced paths are mandatory before launch.
The current fixtures do not establish the behavior of compiled Core modules.

## Validation

```sh
python3 -B -m unittest discover -s tests -v
```

Fixtures use a temporary Git repository and synthetic ESM output, not Core or
production services. The Node.js 24 CI job must execute the real-runtime fixture;
it is skipped locally on older Node versions. Acceptance still requires a
fresh Core build, actual authenticated artifact, clean-host AMD64/ARM64
operational tests, and review/approval of global activation and rollback.

[العربية](PACKAGING.ar.md)
