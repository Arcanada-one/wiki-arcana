#!/usr/bin/env bash
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"
# Run the actual activation script with fake GitHub and broker commands.
activation="$(cat scripts/ci/wiki-release-activation.sh)"

tmpdir="$(mktemp -d)"
trap 'rm -rf -- "$tmpdir"' EXIT
older=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
newer=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
export CURRENT_MAIN="$newer" GITHUB_REF=refs/heads/main
export GITHUB_EVENT_NAME=push GITHUB_API_URL=https://api.example.invalid
export GITHUB_REPOSITORY=example/repo GH_TOKEN=fixture-gh-secret
export github_token=inherited-placeholder
export GITHUB_OUTPUT="$tmpdir/output" CALLS="$tmpdir/broker"
export BROKEN_API="" BAD_RESPONSE="" RAW_RESPONSE="" API_STATUS=200 BROKER_STATUS=0

curl() {
  local header
  [[ "$*" == *' -H @- '* && "$*" != *fixture-gh-secret* && ! -v GH_TOKEN ]] &&
    ! printenv github_token >/dev/null || return 89
  IFS= read -r header
  [[ "$header" == 'Authorization: Bearer fixture-gh-secret' ]] || return 90
  [[ "$*" == *'https://api.example.invalid/repos/example/repo/git/ref/heads/main' ]] || return 1
  [[ -z "$BROKEN_API" ]] || return 22
  if [[ -n "$BAD_RESPONSE" ]]; then
    printf '{"ref":"refs/heads/main","object":{"type":"commit"}}\n'
  else
    local note='"fixture"'
    case "$RAW_RESPONSE" in
      nul) printf '\000' ;;
      invalid-utf8) note=$'"\377"' ;;
      duplicate-key) note='"fixture","note":"again"' ;;
      non-json) note=NaN ;;
    esac
    printf '{"ref":"refs/heads/main","object":{"type":"commit","sha":"%s"},"note":%s}\n' "$CURRENT_MAIN" "$note"
  fi
  printf '\n%s' "$API_STATUS"
}
sudo() {
  [[ ! -v GH_TOKEN && "$*" != *fixture-gh-secret* ]] || return 90
  printf '%s\n' "$*" >>"$CALLS"
  return "$BROKER_STATUS"
}
# Model a qualified installation here. The opt-in spec checks real broker digests.
sha256sum() {
  [[ ! -v GH_TOKEN && "$*" == '--check --strict --status deploy/broker/installed.sha256' ]]
}
jq() {
  [[ ! -v GH_TOKEN && "$*" != *fixture-gh-secret* ]] || return 91
  command jq "$@"
}
python3() {
  [[ ! -v GH_TOKEN && "$*" != *fixture-gh-secret* ]] &&
    ! printenv github_token >/dev/null || return 92
  command python3 "$@"
}
export -f curl sha256sum sudo jq python3
activate() {
  GITHUB_SHA="$1" RELEASE_SHA="$1" bash -c "$activation" <<<fixture-gh-secret
}
authorize() {
  GITHUB_SHA="$newer" WIKI_AUTO_DEPLOY_ENABLED=true bash scripts/ci/wiki-release-readiness.sh <<<fixture-gh-secret
}

activate "$newer"
[[ "$(wc -l <"$CALLS")" -eq 1 ]]
grep -qF " deploy $newer" "$CALLS"

# The older push is dequeued after the newer push already ran.
notice="$(activate "$older")"
[[ "$notice" == '::notice::Skipping superseded automatic release '* ]]
[[ "$(cat "$GITHUB_OUTPUT")" == superseded=true ]]
[[ "$(wc -l <"$CALLS")" -eq 1 ]]

if BROKEN_API=1 activate "$newer" 2>/dev/null ||
  BAD_RESPONSE=1 activate "$newer" 2>/dev/null ||
  API_STATUS=302 activate "$newer" 2>/dev/null; then
  echo 'a failed or malformed tip lookup allowed deployment' >&2
  exit 1
fi
[[ "$(wc -l <"$CALLS")" -eq 1 ]]

# Readiness and activation both consult the same tip helper.
GITHUB_EVENT_NAME=workflow_dispatch authorize
grep -qxF authorized=true "$GITHUB_OUTPUT"
: >"$GITHUB_OUTPUT"
for event in push workflow_dispatch; do
  for raw in nul invalid-utf8 duplicate-key non-json; do
    if GITHUB_EVENT_NAME="$event" RAW_RESPONSE="$raw" authorize 2>/dev/null ||
      GITHUB_EVENT_NAME="$event" RAW_RESPONSE="$raw" activate "$newer" 2>/dev/null; then
      printf 'a %s response allowed %s deployment\n' "$raw" "$event" >&2
      exit 1
    fi
  done
done
[[ ! -s "$GITHUB_OUTPUT" ]]
[[ "$(wc -l <"$CALLS")" -eq 1 ]]

# Manual deployment requires the current commit. Older releases use broker rollback.
if GITHUB_EVENT_NAME=workflow_dispatch activate "$older" 2>/dev/null ||
  GITHUB_EVENT_NAME=workflow_dispatch BROKEN_API=1 activate "$newer" 2>/dev/null; then
  echo 'a stale or unverified manual dispatch reached the deployment path' >&2
  exit 1
fi
[[ "$(wc -l <"$CALLS")" -eq 1 ]]
GITHUB_EVENT_NAME=workflow_dispatch activate "$newer"
[[ "$(wc -l <"$CALLS")" -eq 2 ]]
[[ "$(grep -cF " deploy $newer" "$CALLS")" -eq 2 ]]

# The broker also checks after building. Its supersession code is a push skip.
: >"$GITHUB_OUTPUT"
BROKER_STATUS=76 activate "$newer"
[[ "$(cat "$GITHUB_OUTPUT")" == superseded=true ]]
: >"$GITHUB_OUTPUT"
if BROKER_STATUS=76 GITHUB_EVENT_NAME=workflow_dispatch activate "$newer"; then exit 1; fi
[[ ! -s "$GITHUB_OUTPUT" ]]

echo 'deployment tip guard self-test: PASS'
