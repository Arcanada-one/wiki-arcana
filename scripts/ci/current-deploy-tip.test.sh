#!/usr/bin/env bash
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"
# Run the actual activation block with fake GitHub and broker commands.
activation="$(awk '
  /^        id: activation$/ { step=1 }
  step && /^        run: \|$/ { shell=1; next }
  shell && !/^          / { exit }
  shell { print substr($0, 11) }
' .github/workflows/deploy.yml)"
[[ -n "$activation" ]]

tmpdir="$(mktemp -d)"
trap 'rm -rf -- "$tmpdir"' EXIT
older=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
newer=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
export CURRENT_MAIN="$newer" GITHUB_REF=refs/heads/main
export GITHUB_EVENT_NAME=push GITHUB_API_URL=https://api.example.invalid
export GITHUB_REPOSITORY=example/repo GH_TOKEN=fixture-gh-secret
export GITHUB_OUTPUT="$tmpdir/output" CALLS="$tmpdir/broker"
export BROKEN_API="" BAD_RESPONSE=""

curl() {
  local header
  [[ "$*" == *' -H @- '* && "$*" != *fixture-gh-secret* && ! -v GH_TOKEN ]] || return 89
  IFS= read -r header
  [[ "$header" == 'Authorization: Bearer fixture-gh-secret' ]] || return 90
  [[ "$*" == *'https://api.example.invalid/repos/example/repo/git/ref/heads/main' ]] || return 1
  [[ -z "$BROKEN_API" ]] || return 22
  if [[ -n "$BAD_RESPONSE" ]]; then
    printf '{"ref":"refs/heads/main","object":{"type":"commit"}}\n'
  else
    printf '{"ref":"refs/heads/main","object":{"type":"commit","sha":"%s"}}\n' "$CURRENT_MAIN"
  fi
}
sudo() {
  [[ ! -v GH_TOKEN && "$*" != *fixture-gh-secret* ]] || return 90
  printf '%s\n' "$*" >>"$CALLS"
}
# Model a qualified installation here. The opt-in spec checks real broker digests.
sha256sum() {
  [[ ! -v GH_TOKEN && "$*" == '--check --strict --status deploy/broker/installed.sha256' ]]
}
jq() {
  [[ ! -v GH_TOKEN && "$*" != *fixture-gh-secret* ]] || return 91
  command jq "$@"
}
export -f curl sha256sum sudo jq
activate() {
  GITHUB_SHA="$1" RELEASE_SHA="$1" bash -c "$activation"
}

activate "$newer"
[[ "$(wc -l <"$CALLS")" -eq 1 ]]
grep -qF " deploy $newer" "$CALLS"

# The older push is dequeued after the newer push already ran.
notice="$(activate "$older")"
[[ "$notice" == '::notice::Skipping superseded automatic release '* ]]
[[ "$(cat "$GITHUB_OUTPUT")" == superseded=true ]]
[[ "$(wc -l <"$CALLS")" -eq 1 ]]

if BROKEN_API=1 activate "$older" 2>/dev/null || BAD_RESPONSE=1 activate "$older" 2>/dev/null; then
  echo 'a failed or malformed tip lookup allowed deployment' >&2
  exit 1
fi
[[ "$(wc -l <"$CALLS")" -eq 1 ]]

# Manual recovery retains its existing route even when GitHub tip lookup fails.
GITHUB_EVENT_NAME=workflow_dispatch BROKEN_API=1 activate "$older"
[[ "$(wc -l <"$CALLS")" -eq 2 ]]
grep -qF " deploy $older" "$CALLS"

echo 'deployment tip guard self-test: PASS'
