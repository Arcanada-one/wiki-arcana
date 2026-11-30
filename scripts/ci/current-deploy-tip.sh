#!/usr/bin/env bash
# Print true for the current main revision and false for a superseded push.
# A stale manual request, API error or invalid response exits nonzero.
set -euo pipefail
set +a

case "${GITHUB_EVENT_NAME:-}" in
  push|workflow_dispatch) ;;
  *) exit 1 ;;
esac

[[ "${GITHUB_REF:-}" == refs/heads/main && "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ ]]
: "${GITHUB_API_URL:?}" "${GITHUB_REPOSITORY:?}"
unset GH_TOKEN
export -n github_token
IFS= read -r github_token
[[ "$github_token" =~ ^[A-Za-z0-9_.-]+$ ]]

response="$(printf 'Authorization: Bearer %s\n' "$github_token" |
  curl --disable --proto '=https' --fail --silent --show-error --max-time 10 \
    --write-out '\n%{http_code}' \
    -H 'Accept: application/vnd.github+json' \
    -H @- \
    -H 'Cache-Control: no-cache' \
    -H 'X-GitHub-Api-Version: 2022-11-28' \
    "${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/git/ref/heads/main")"
unset github_token
[[ "${response##*$'\n'}" == 200 ]]
current="$(jq -ers --arg release "$GITHUB_SHA" '
    if length == 1 and .[0].ref == "refs/heads/main" and
       .[0].object.type == "commit" and
       (.[0].object.sha | strings | length == 40 and test("^[0-9a-f]{40}$"))
    then (.[0].object.sha == $release | tostring)
    else error("Expected a single current main commit")
    end
  ' <<<"${response%$'\n'*}")"
if [[ "$GITHUB_EVENT_NAME" == workflow_dispatch && "$current" != true ]]; then
  echo '::error::Manual deployment requires the current main revision' >&2
  exit 1
fi
printf '%s\n' "$current"
