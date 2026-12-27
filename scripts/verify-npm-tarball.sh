#!/usr/bin/env bash
# Verify the packed @vibress/cli npm tarball in clean Linux AMD64 and ARM64 containers.
# Guarantees cleanup of containers and temp directories on exit, error, or signal.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
IMAGE="${VIBRESS_VERIFY_NODE_IMAGE:-node:24-slim}"
PLATFORMS=(${VIBRESS_VERIFY_PLATFORMS:-linux/amd64 linux/arm64})
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/vibress-npm-verify.XXXXXXXX")"
CONTAINERS=()

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  for cid in "${CONTAINERS[@]:-}"; do
    if [[ -n "$cid" ]]; then
      docker rm -f "$cid" >/dev/null 2>&1 || true
    fi
  done
  rm -rf -- "$WORK_DIR"
  exit "$rc"
}
trap cleanup EXIT INT TERM

echo "=== Building @vibress/cli and packing npm tarball ==="
(cd "$REPO_ROOT" && npm run build >/dev/null)
(cd "$REPO_ROOT/packages/cli" && npm pack --pack-destination "$WORK_DIR" >/dev/null)
TARBALL="$(find "$WORK_DIR" -maxdepth 1 -name '*.tgz' | head -n 1)"
if [[ -z "$TARBALL" || ! -f "$TARBALL" ]]; then
  echo "Failed to locate packed .tgz tarball" >&2
  exit 1
fi
TARBALL_NAME="$(basename "$TARBALL")"
echo "Tarball: $TARBALL_NAME"
tar -tzf "$TARBALL" | sort

for plat in "${PLATFORMS[@]}"; do
  echo ""
  echo "=== Verifying on $plat ($IMAGE) ==="
  CNAME="vibress-cli-verify-$(echo "$plat" | tr '/' '-')-$$"
  CONTAINERS+=("$CNAME")
  docker run --rm --name "$CNAME" --platform "$plat" \
    -v "$TARBALL:/tmp/$TARBALL_NAME:ro" \
    "$IMAGE" bash -euo pipefail -c "
      echo 'Node:' \$(node --version) 'Arch:' \$(uname -m)
      npm install -g \"/tmp/$TARBALL_NAME\" >/dev/null
      which vibress
      vibress --version
      vibress version --json
      vibress --help | head -n 5
      vibress --help --lang ar | head -n 5
      TMP_TARGET=\"\$(mktemp -d)/مسار عربي/site\"
      vibress setup --dir \"\$TMP_TARGET\" --site-url https://example.org --json >/dev/null
      MODE=\$(stat -c '%a' \"\$TMP_TARGET/.env\")
      test \"\$MODE\" = '600'
      OUT=\$(vibress config get POSTGRES_PASSWORD --dir \"\$TMP_TARGET\" --json)
      echo \"\$OUT\" | grep -q '\*\*\*\*\*\*\*\*'
      vibress config validate --dir \"\$TMP_TARGET\" --json >/dev/null
      set +e
      vibress uninstall --dir \"\$TMP_TARGET\" >/dev/null 2>&1
      RC=\$?
      set -e
      test \"\$RC\" -eq 2
      set +e
      vibress install --dir /tmp/fresh-install --version 0.2.0 >/dev/null 2>&1
      RC=\$?
      set -e
      test \"\$RC\" -eq 2
      vibress doctor --dir \"\$TMP_TARGET\" --lang ar --json >/dev/null || test \$? -eq 4
      npx --yes --package \"/tmp/$TARBALL_NAME\" vibress version --json >/dev/null
      rm -rf \"\$(dirname \"\$TMP_TARGET\")\"
      echo 'PASS:' '$plat'
    "
done

echo ""
echo "=== All platform verifications passed ==="
