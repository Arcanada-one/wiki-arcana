#!/usr/bin/env bash
set -euo pipefail
set +a

: "${GITHUB_API_URL:?}" "${GITHUB_REPOSITORY:?}"
unset GH_TOKEN
export -n github_token
IFS= read -r github_token
[[ "$github_token" =~ ^[A-Za-z0-9_.-]+$ ]]
if [[ ! "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ ]]; then
  echo '::error::A full commit SHA is required to verify release CI' >&2
  exit 1
fi

api() {
  local response
  response="$(printf 'Authorization: Bearer %s\n' "$github_token" |
    curl --disable --proto '=https' --fail --silent --show-error --max-time 30 \
      --write-out '\n%{http_code}' \
      -H 'Accept: application/vnd.github+json' \
      -H @- \
      -H 'X-GitHub-Api-Version: 2022-11-28' "$@")" || return
  [[ "${response##*$'\n'}" == 200 ]] || return 1
  printf '%s' "${response%$'\n'*}"
}

repo_api="${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}"
# Poll immediately, then wait at most 52 minutes between polls.
# Limit individual API calls as well as the overall workflow job.
max_polls=27
for ((poll = 1; poll <= max_polls; poll++)); do
  current="$(scripts/ci/current-deploy-tip.sh <<<"$github_token")"
  if [[ "$current" == false ]]; then
    echo "::notice::Skipping superseded automatic release ${GITHUB_SHA} while awaiting CI"
    exit 76
  fi
  [[ "$current" == true ]]
  listing="$(api --get "${repo_api}/actions/workflows/ci.yml/runs" \
    --data-urlencode branch=main --data-urlencode event=push \
    --data-urlencode "head_sha=$GITHUB_SHA" --data-urlencode per_page=1)"
  run="$(jq -cs '
      if length == 1 and (.[0].workflow_runs | type == "array") then
        .[0].workflow_runs[0]
      else error("Expected one workflow run listing") end
    ' <<<"$listing")"

  if [[ "$run" != null ]]; then
    if ! jq -e --arg sha "$GITHUB_SHA" '
      .head_sha == $sha and .head_branch == "main" and .event == "push"
    ' <<<"$run" >/dev/null; then
      echo "::error::CI response did not identify a main push for $GITHUB_SHA" >&2
      exit 1
    fi

    if jq -e '.status == "completed"' <<<"$run" >/dev/null; then
      if ! jq -e '.conclusion == "success"' <<<"$run" >/dev/null; then
        echo "::error::Main push CI did not succeed for $GITHUB_SHA" >&2
        exit 1
      fi

      run_id="$(jq -er '.id | numbers | tostring | select(test("^[1-9][0-9]*$"))' <<<"$run")"
      attempt="$(jq -er '.run_attempt | numbers | tostring | select(test("^[1-9][0-9]*$"))' <<<"$run")"
      if ! api "${repo_api}/actions/runs/$run_id/attempts/$attempt/jobs" |
        jq -e '
          def passed($name): any(.jobs[]; .name == $name and .status == "completed" and .conclusion == "success");
          passed("signed-release-candidate") and passed("production-storage-image-migration-rehearsal")
        ' >/dev/null; then
        echo "::error::Signed release candidate and migration rehearsal must both pass for $GITHUB_SHA" >&2
        exit 1
      fi

      echo "Verified main push CI run $run_id attempt $attempt for $GITHUB_SHA"
      exit 0
    fi
  fi

  if ((poll < max_polls)); then
    echo "Waiting for main push CI for $GITHUB_SHA ($poll/$max_polls)"
    sleep 120
  fi
done

echo "::error::Timed out waiting for successful main push CI for $GITHUB_SHA" >&2
exit 1
