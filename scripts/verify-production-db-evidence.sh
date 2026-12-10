#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_TOKEN:?Actions API token is required}"
: "${GITHUB_REPOSITORY:?Repository is required}"
: "${GITHUB_API_URL:?Actions API URL is required}"
if [[ ! "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ ]]; then
  echo '::error::A full deployment commit SHA is required' >&2
  exit 1
fi

repo_api() {
  printf 'Authorization: Bearer %s\n' "$GITHUB_TOKEN" |
    curl --disable --fail --silent --show-error --max-time 15 --proto '=https' \
      --header @- --header 'Accept: application/vnd.github+json' \
      "$GITHUB_API_URL/repos/$GITHUB_REPOSITORY/$1"
}

verify_evidence() {
  local variable="$1" run_id="$2" workflow="$3" path="$4" job="$5" max_age="$6"
  local metadata evidence_sha attempt
  if [[ ! "$run_id" =~ ^[1-9][0-9]{0,18}$ ]]; then
    echo "::error::$variable must contain a GitHub Actions run ID" >&2
    return 1
  fi

  # Use the creation time so rerunning an old backup cannot refresh its age.
  if ! metadata="$(repo_api "actions/runs/$run_id" | jq -er \
    --arg id "$run_id" --arg repo "$GITHUB_REPOSITORY" --arg workflow "$workflow" \
    --arg path "$path" --argjson max_age "$max_age" '
    select(
      (.id | tostring) == $id and
      .repository.full_name == $repo and .head_repository.full_name == $repo and
      .head_branch == "main" and .name == $workflow and
      (.path == $path or .path == ($path + "@main") or .path == ($path + "@refs/heads/main")) and
      (.event == "workflow_dispatch" or ($max_age > 0 and .event == "schedule")) and
      .status == "completed" and .conclusion == "success" and
      (.head_sha | test("^[0-9a-f]{40}$")) and
      (.run_attempt | type == "number" and . >= 1 and . == floor)
    )
    | (now - (.created_at | fromdateiso8601)) as $age
    | select($age >= 0 and ($max_age == 0 or $age <= $max_age))
    | [.head_sha, .run_attempt] | @tsv
  ')"; then
    echo "::error::$variable does not identify a successful, eligible production evidence run" >&2
    return 1
  fi

  read -r evidence_sha attempt <<<"$metadata"
  if ! repo_api "compare/$evidence_sha...${GITHUB_SHA}?per_page=1" |
    jq -e --arg sha "$evidence_sha" '
      (.status == "ahead" or .status == "identical") and .merge_base_commit.sha == $sha
    ' >/dev/null; then
    echo "::error::$variable evidence commit is outside the deployment commit history" >&2
    return 1
  fi

  if ! repo_api "actions/runs/$run_id/attempts/$attempt/jobs?per_page=100" |
    jq -e --arg job "$job" --arg id "$run_id" '
      [.jobs[] | select(.name == $job)] |
      length == 1 and all(.[]; (.run_id | tostring) == $id and
        .status == "completed" and .conclusion == "success")
    ' >/dev/null; then
    echo "::error::$variable lacks the successful verification job in the selected attempt" >&2
    return 1
  fi

  echo "Verified $variable using run $run_id attempt $attempt"
}

verify_evidence WIKI_VERIFIED_BACKUP_EVIDENCE "${WIKI_VERIFIED_BACKUP_EVIDENCE:-}" \
  'Production backup' '.github/workflows/production-backup.yml' 'verify-production-backup-restore' 86400
verify_evidence WIKI_SCHEMA_V0_MIGRATION_EVIDENCE "${WIKI_SCHEMA_V0_MIGRATION_EVIDENCE:-}" \
  'Production schema v0' '.github/workflows/production-schema-v0.yml' 'verify-production-schema-v0' 0
