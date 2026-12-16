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

decoder="${BASH_SOURCE[0]%/*}/../deploy/broker/decode-http-json.py"
api() {
  printf 'Authorization: Bearer %s\n' "$github_token" |
    curl --disable --proto '=https' --fail --silent --show-error --max-time 30 \
      --write-out '\n%{http_code}' \
      -H 'Accept: application/vnd.github+json' \
      -H @- \
      -H 'X-GitHub-Api-Version: 2022-11-28' "$@" |
    python3 -IBS "$decoder" || return 1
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
  run="$(jq -c '
      if (.workflow_runs | type == "array" and length <= 1) and
         all(.workflow_runs[]; type == "object" and (.status | type == "string" and length > 0) and
             (.conclusion | type == "string" or type == "null")) then
        .workflow_runs[0]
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
      if ! api "${repo_api}/actions/runs/$run_id/attempts/$attempt/jobs?per_page=100" |
        jq -e '
          def passed($name): [.jobs[] | select(.name == $name)] |
            length == 1 and .[0].status == "completed" and .[0].conclusion == "success";
          (.jobs | type == "array") and .total_count == (.jobs | length) and
          all(.jobs[]; type == "object" and (.name | type == "string" and length > 0) and
              (.status | type == "string" and length > 0) and (.conclusion | type == "string" or type == "null")) and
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
