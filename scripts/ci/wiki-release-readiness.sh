#!/usr/bin/env bash
set -euo pipefail
set +a
unset GH_TOKEN
export -n github_token

if [[ "$GITHUB_EVENT_NAME" == push && "${WIKI_AUTO_DEPLOY_ENABLED:-}" != true ]]; then
  echo '::notice::Automatic Wiki deployment is disabled'
  exit 0
fi
IFS= read -r github_token
if [[ "$GITHUB_EVENT_NAME" == push ]]; then
  # The CI waiter checks the tip before its first poll and after every wait.
  result=0
  bash scripts/wait-for-release-ci.sh <<<"$github_token" || result=$?
  if [[ "$result" == 76 ]]; then exit 0; fi
  if [[ "$result" != 0 ]]; then exit "$result"; fi
fi
current="$(scripts/ci/current-deploy-tip.sh <<<"$github_token")"
unset github_token
if [[ "$current" == false ]]; then
  echo "::notice::Skipping superseded automatic release ${GITHUB_SHA} before authorization"
  exit 0
fi
[[ "$current" == true ]]
printf 'authorized=true\n' >>"$GITHUB_OUTPUT"
