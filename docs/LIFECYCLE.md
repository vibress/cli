# Private CLI lifecycle — preview

Use a reviewed helper checkout on Linux, Python 3.11+, and a private,
caller-owned absolute staging root with trusted ancestors. Stage approved
archives into the same root using [packaging and staging](PACKAGING.md).
Selection changes only local CLI metadata. It never upgrades, rolls back,
or removes a Vibress deployment, database or container volume.

## Select a staged version

Obtain the archive, exact version, source revision and archive SHA-256 from
an independently authenticated, current approval; verify its revocation
status. The receipt and local state are not signatures or release authority.
Use the directory basename printed by the staging helper, not an arbitrary
path. These placeholders do not identify an available release.

```sh
python3 -B scripts/cli_lifecycle.py --root "$PRIVATE_ROOT" activate \
  --staged-name "$STAGED_NAME" --archive "$APPROVED_ARCHIVE" \
  --version "$APPROVED_VERSION" --revision "$APPROVED_REVISION" \
  --approved-sha256 "$APPROVED_ARCHIVE_SHA256"
```

The helper verifies the archive against the approved digest and metadata,
compares every staged payload file, receipt, launcher, type and mode, and
atomically selects the verified directory. It serializes selection with an
exclusive filesystem lock. Re-selecting the identical active record is a
no-op. Selecting another record preserves the previous selection and all
staged directories. The state and lock remain private. A failure before
atomic replacement leaves the old selection intact. If storage reports an
error after replacement, inspect status before retrying; the replacement
may already have occurred. Do not use a shared or untrusted filesystem.

## Inspect and invoke

```sh
python3 -B scripts/cli_lifecycle.py --root "$PRIVATE_ROOT" status
python3 -B scripts/cli_lifecycle.py --root "$PRIVATE_ROOT" run -- version --json
```

Status reports local selection, not validity of release authorization. Run
rechecks the selected file inventory, permissions and recorded digests, then
executes the existing launcher directly, preserving CLI arguments and exit
codes. It does not install Node.js or patch Core. The local state is trusted
operator-owned metadata, not an independent trust root. The checks detect
accidental changes, not an attacker able to rewrite both files and state or
race execution as the same user. Reconfirm authorization and the artifact
before use, particularly after changing a machine or restoring backups. The
launcher and PATH/runtime must be trusted. Do not delete staged files while
commands run. Use explicit deployment paths for operator commands.

The candidate Core dispatch guard has a known spaced-path compatibility risk;
fixture tests cannot certify the actual compiled Core CLI. Validate version
output and supported commands with the real artifact before delivery.

## Roll back CLI selection

```sh
python3 -B scripts/cli_lifecycle.py --root "$PRIVATE_ROOT" rollback \
  --archive "$APPROVED_PREVIOUS_ARCHIVE" --version "$APPROVED_PREVIOUS_VERSION" \
  --revision "$APPROVED_PREVIOUS_REVISION" \
  --approved-sha256 "$APPROVED_PREVIOUS_ARCHIVE_SHA256"
```

Rollback requires fresh independent approval of the previous artifact and
rechecks its bytes before swapping active and previous. There is no deletion,
global symlink, PATH change, public publishing or automatic rollback of Core.
No compatible signed CLI release is confirmed available. Real release and
clean-host tests remain mandatory.

[العربية](LIFECYCLE.ar.md)
