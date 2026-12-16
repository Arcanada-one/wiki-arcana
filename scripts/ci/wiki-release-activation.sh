#!/usr/bin/env bash
set -euo pipefail
set +a
unset GH_TOKEN
export -n github_token

IFS= read -r github_token
if ! sha256sum --check --strict --status deploy/broker/installed.sha256; then
  echo '::error::Wiki deploy broker identity mismatch. Root must install and verify the reviewed broker from merged main.' >&2
  exit 1
fi
current="$(scripts/ci/current-deploy-tip.sh <<<"$github_token")"
unset github_token
if [[ "$current" == false ]]; then
  printf 'superseded=true\n' >>"$GITHUB_OUTPUT"
  echo "::notice::Skipping superseded automatic release ${GITHUB_SHA} before deploy"
  exit 0
fi
[[ "$current" == true ]]
result=0
sudo -n /usr/local/sbin/wiki-arcana-deploy deploy "$GITHUB_SHA" "$GITHUB_EVENT_NAME" || result=$?
if [[ "$result" == 76 && "$GITHUB_EVENT_NAME" == push ]]; then
  printf 'superseded=true\n' >>"$GITHUB_OUTPUT"
  exit 0
fi
exit "$result"
