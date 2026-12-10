#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_REPOSITORY:?Repository is required}"
if [[ ! "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ ]]; then
  echo '::error::A full commit SHA is required to verify release CI' >&2
  exit 1
fi

while true; do
  run="$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs" \
    -f branch=main -f event=push -f head_sha="$GITHUB_SHA" -F per_page=1 |
    jq -c --arg sha "$GITHUB_SHA" '
      .workflow_runs[0] |
      select(.head_sha == $sha and .head_branch == "main" and .event == "push")
    ')"

  if [[ -n "$run" ]] && jq -e '.status == "completed"' <<<"$run" >/dev/null; then
    if ! jq -e '.conclusion == "success"' <<<"$run" >/dev/null; then
      echo "::error::Main push CI failed for $GITHUB_SHA" >&2
      exit 1
    fi

    run_id="$(jq -er '.id | numbers' <<<"$run")"
    attempt="$(jq -er '.run_attempt | numbers' <<<"$run")"
    if ! gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run_id/attempts/$attempt/jobs" |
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

  echo "Waiting for main push CI for $GITHUB_SHA"
  sleep 120
done
