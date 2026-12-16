#!/usr/bin/env bash
set -euo pipefail
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
export FIXTURE="$scratch"
export OLD=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
export CURRENT=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
export GITHUB_REF=refs/heads/main GITHUB_API_URL=https://api.example.invalid
export GITHUB_REPOSITORY=fixture/wiki WIKI_AUTO_DEPLOY_ENABLED=true
printf '%s\n' "$OLD" >"$FIXTURE/live"

curl() {
  local header tip
  IFS= read -r header
  [[ "$header" == 'Authorization: Bearer fixture-ci-key' && "$*" != *fixture-ci-key* ]] || return 90
  case "$*" in
    *'/git/ref/heads/main')
      tip="$(cat "$FIXTURE/live")"
      jq -nc --arg tip "$tip" '{ref:"refs/heads/main",object:{type:"commit",sha:$tip}}'
      ;;
    *'actions/workflows/ci.yml/runs '*)
      if [[ "${INVALID_RESPONSE:-}" == listing ]]; then printf '\000'; fi
      if [[ "$GITHUB_SHA" == "$OLD" ]]; then
        printf '%s\n' '{"workflow_runs":[]}'
      else
        jq -nc --arg sha "$CURRENT" '{workflow_runs:[{id:42,run_attempt:2,head_sha:$sha,head_branch:"main",event:"push",status:"completed",conclusion:"success"}]}'
      fi
      ;;
    *'/actions/runs/42/attempts/2/jobs?per_page=100')
      if [[ "${INVALID_RESPONSE:-}" == jobs ]]; then printf '\000'; fi
      jq -nc '{total_count:2,jobs:[{name:"signed-release-candidate",status:"completed",conclusion:"success"},{name:"production-storage-image-migration-rehearsal",status:"completed",conclusion:"success"}]}'
      ;;
    *) return 91 ;;
  esac
  printf '\n200'
}
sleep() {
  [[ "$GITHUB_SHA" == "$OLD" && "$1" == 120 ]] || return 92
  touch "$FIXTURE/waiting"
  for ((tick=0; tick<400; tick++)); do
    [[ ! -e "$FIXTURE/resume" ]] || return 0
    command sleep .02
  done
  return 93
}
sha256sum() { test "$*" = '--check --strict --status deploy/broker/installed.sha256'; }
sudo() {
  [[ "$*" == "-n /usr/local/sbin/wiki-arcana-deploy deploy $CURRENT $GITHUB_EVENT_NAME" ]] || return 94
  printf '%s %s\n' "$GITHUB_EVENT_NAME" "$GITHUB_SHA" >>"$FIXTURE/broker"
}
export -f curl sha256sum sleep sudo

run_ready() {
  GITHUB_EVENT_NAME="$1" GITHUB_SHA="$2" GITHUB_OUTPUT="$3" \
    bash scripts/ci/wiki-release-readiness.sh <<<fixture-ci-key
}
run_activation() {
  GITHUB_EVENT_NAME="$1" GITHUB_SHA="$2" GITHUB_OUTPUT="$3" \
    bash scripts/ci/wiki-release-activation.sh <<<fixture-ci-key
}
: >"$FIXTURE/A"
run_ready push "$OLD" "$FIXTURE/A" >"$FIXTURE/A.log" 2>&1 &
pending=$!
finish() {
  touch "$FIXTURE/resume"
  wait "$pending" || true
  rm -rf -- "$scratch"
}
trap finish EXIT
for ((tick=0; tick<400; tick++)); do
  [[ ! -e "$FIXTURE/waiting" ]] || break
  command sleep .02
done
[[ -e "$FIXTURE/waiting" ]]
printf '%s\n' "$CURRENT" >"$FIXTURE/live"
for response in listing jobs; do
  : >"$FIXTURE/invalid"
  if INVALID_RESPONSE="$response" run_ready push "$CURRENT" "$FIXTURE/invalid" >"$FIXTURE/invalid.log" 2>&1; then
    printf 'malformed %s response allowed authorization\n' "$response" >&2
    exit 1
  fi
  grep -Fq 'Invalid HTTP JSON response' "$FIXTURE/invalid.log"
  [[ ! -s "$FIXTURE/invalid" && ! -e "$FIXTURE/broker" ]]
done
for event in push workflow_dispatch; do
  run_ready "$event" "$CURRENT" "$FIXTURE/$event"
  grep -Fxq 'authorized=true' "$FIXTURE/$event"
  run_activation "$event" "$CURRENT" "$FIXTURE/$event"
done
test -s "$FIXTURE/broker"
kill -0 "$pending"
touch "$FIXTURE/resume"
wait "$pending"
test ! -s "$FIXTURE/A"
grep -Fq 'while awaiting CI' "$FIXTURE/A.log"
test "$(cat "$FIXTURE/broker")" = "$(printf 'push %s\nworkflow_dispatch %s' "$CURRENT" "$CURRENT")"
echo 'Pending A skipped, ready B and current manual C activated while A waited'
