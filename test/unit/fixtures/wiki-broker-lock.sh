#!/usr/bin/env bash
set -euo pipefail

root="$1"
scenario="$2"
mode="$3"
export WIKI_ARCANA_BROKER_TEST_ROOT="$root"
export WIKI_ARCANA_BROKER_TEST_DEADLINE=15
if [[ "$scenario" == separate-session ]]; then WIKI_ARCANA_BROKER_TEST_DEADLINE=2; fi
# shellcheck source=/dev/null
source deploy/broker/wiki-arcana-deploy

candidate=1111111111111111111111111111111111111111
fixture_previous=2222222222222222222222222222222222222222
id() { [[ "$*" == -u ]] && echo 0; }
install() { [[ "${!#}" == "$LOCK_DIR" && -d "$LOCK_DIR" ]]; }
fetch_commit() { [[ "$1" == "$candidate" ]]; }
require_current_main() { [[ "$*" == "$candidate push" ]]; }

stat() {
  case "$*" in
    "-c %u:%a -- $VERIFIED_RELEASE") echo '0:600' ;;
    "-c %U:%G $RELEASES_DIR/$fixture_previous") echo 'root:wiki-arcana' ;;
    *) command stat "$@" ;;
  esac
}

git() { [[ "$*" == "-C $CHECKOUT merge-base --is-ancestor $fixture_previous $fixture_previous" ]]; }

wait_as_writer() {
  run_bounded "$BUILD_SECONDS" python3 test/unit/fixtures/wiki-broker-lock.py writer "$root" "$scenario"
}

build_release() {
  [[ "$1" == "$candidate" ]] || return 1
  if [[ "$mode" == contender ]]; then
    echo 'second deploy reached preparation' >&2
    return 1
  fi
  case "$scenario" in
    uncertain-cutover|manager-pending) ;;
    *) wait_as_writer ;;
  esac
}

if [[ "$scenario" == manager-pending ]]; then
  run_bounded() { shift; "$@"; }
  systemctl() {
    case "$*" in
      "list-jobs --no-legend --no-pager --plain --no-ask-password $SERVICE")
        printf 'inspected\n' >>"$root/manager-inspections"
        case "$(cat "$root/manager-query")" in
          unavailable) return 1 ;;
          malformed) printf 'unrecognized response\n'; return 0 ;;
        esac
        if [[ -f "$root/manager-pending" ]]; then
          printf '17 wiki-arcana.service restart running\n'
        fi
        ;;
      "restart $SERVICE")
        local active
        active="$(readlink -f -- "$CURRENT_LINK")" || return 1
        if [[ "${active##*/}" == "$candidate" ]]; then
          touch "$root/manager-request" || return 1
          while [[ ! -f "$root/manager-terminal" ]]; do sleep 0.02; done
        else
          printf '%s\n' "${active##*/}" >"$root/manager-served"
          touch "$root/manager-rollback"
        fi
        ;;
      *) return 1 ;;
    esac
  }
else
  query_service_jobs() { :; }
  restart_service() {
    local revision
    revision="$(readlink -f -- "$CURRENT_LINK")" || return 1
    if [[ "$scenario" == uncertain-cutover && "$revision" == "$RELEASES_DIR/$candidate" ]]; then
      wait_as_writer
    fi
  }
fi

curl() {
  case "${!#}" in
    http://127.0.0.1:4110/health) printf '{"status":"ok"}\n200' ;;
    http://127.0.0.1:4110/version)
      local active
      active="$(readlink -f -- "$CURRENT_LINK")" || return 1
      if [[ "$scenario" == manager-pending ]]; then
        active="$(cat "$root/manager-served")" || return 1
      fi
      printf '{"service":"wiki-arcana","revision":"%s"}\n200' "${active##*/}"
      ;;
    *) return 1 ;;
  esac
}

run_fixture() {
  printf '%s\n' "$BASHPID" >"$root/controller"
  if [[ "$mode" == rollback ]]; then
    rollback_and_record "$fixture_previous"
  else
    deploy_release "$candidate" push
  fi
}

case "$mode" in
  legacy) with_deploy_lock run_fixture ;;
  launch) run_supervisor --lock "$LOCK_DIR" "$BASHPID" /bin/bash "$0" "$root" "$scenario" forward ;;
  *) run_fixture ;;
esac
