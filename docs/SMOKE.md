# Explicit CLI artifact smoke test — preview

Before selecting a staged CLI, use this optional probe to detect a launcher that
exits successfully without running the entrypoint, a known risk with the
candidate Core file-URL dispatch guard on paths containing spaces. It is not a
workaround for that Core defect. Review the exact released code and obtain
current independently authenticated approval of its archive digest, version,
revision and revocation status before executing any downloaded program.

On a trusted Linux AMD64 or ARM64 host with Python 3.11+, Bash and stable Node
24+, stage the approved archive using [PACKAGING.md](PACKAGING.md). Then run:

```sh
python3 -B scripts/cli_smoke.py --root "$PRIVATE_ROOT" \
  --staged-name "$STAGED_NAME" --archive "$APPROVED_ARCHIVE" \
  --version "$APPROVED_VERSION" --revision "$APPROVED_REVISION" \
  --approved-sha256 "$APPROVED_ARCHIVE_SHA256"
```

The helper uses the existing lifecycle lock and approved-record validation.
It checks every staged byte against the pinned archive and runs only the
verified launcher's `version --json` with an explicit fresh private working
directory (no deployment). It requires nonempty JSON with the exact version,
stable Node 24+, Linux and matching host architecture, and a zero exit code.
The probe uses one 15-second deadline for stdout reading and child exit, and
stops capture at 4096 bytes (plus one byte to detect overflow). It closes
stdin, discards stderr, and terminates the probe process group on timeout or
capture failure. Only the trusted runtime PATH is inherited; HOME and TMPDIR
point to the private working directory and locale is fixed to C.UTF-8. It
checks staged bytes again, emits a compact evidence
report, and never writes active/previous selection or starts Core services.
No arbitrary CLI arguments or release downloads are accepted.

This executes already approved code: it is not a sandbox, not independent
authentication or revocation verification, and does not protect against a
same-user attacker, malicious approved code or an untrusted PATH/runtime.
This is not OS isolation: approved code can still access files and network
and descendants can escape the process group. The deadline does not bound
lock acquisition, archive validation, process creation or kernel stalls.
Use a disposable trusted host with no secrets or production services. The
existing lifecycle lock file may be created; temporary working directories
are cleaned on normal completion and failure. Repeat against actual compiled
artifacts on ordinary and spaced paths, both architectures, and retain exact
evidence. CI uses simulated reports and real synthetic subprocess/Node
fixtures; it cannot close the actual Core dispatch issue. Do not activate on failure. A successful probe is not
production certification or operational acceptance. See [DELIVERY.md](DELIVERY.md).

[العربية](SMOKE.ar.md)
