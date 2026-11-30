#!/usr/bin/env bash
# Print true for manual recovery or the current main push, false for a stale
# push. API and validation errors are separate failures.
set -euo pipefail

case "${GITHUB_EVENT_NAME:-}" in
  workflow_dispatch) printf 'true\n'; exit 0 ;;
  push) ;;
  *) exit 1 ;;
esac

[[ "${GITHUB_REF:-}" == refs/heads/main && "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ ]]
: "${GITHUB_API_URL:?}" "${GITHUB_REPOSITORY:?}"
unset GH_TOKEN
IFS= read -r github_token
[[ "$github_token" =~ ^[A-Za-z0-9_.-]+$ ]]

printf 'Authorization: Bearer %s\n' "$github_token" |
  curl --disable --proto '=https' --fail --silent --show-error --max-time 10 \
    -H 'Accept: application/vnd.github+json' \
    -H @- \
    -H 'Cache-Control: no-cache' \
    -H 'X-GitHub-Api-Version: 2022-11-28' \
    "${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/git/ref/heads/main" |
  jq -ers --arg release "$GITHUB_SHA" '
    if length == 1 and .[0].ref == "refs/heads/main" and
       .[0].object.type == "commit" and
       (.[0].object.sha | strings | test("^[0-9a-f]{40}$"))
    then (.[0].object.sha == $release | tostring)
    else error("Expected a single current main commit")
    end
  '
