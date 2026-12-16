#!/usr/bin/env bash
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd)"
# shellcheck source=/dev/null
source "$root/deploy/broker/wiki-arcana-deploy"

# The activation-only fixture stubs fetch and build. The separate offline
# rollback fixture exercises the ancestry boundary using real Git objects.
if [[ -n "${WIKI_ARCANA_BROKER_TEST_ROOT:-}" ]]; then
  mkdir -p -- "${CHECKOUT%/*}"
  run_bounded() { shift; "$@"; }
  query_service_jobs() { :; }
  # These identity checks represent an already qualified installation.
  # The transaction fixture exercises first-activation anchor creation and validation.
  if [[ "${BROKER_VERB:-}" == deploy ]]; then
    record_verified_release "$(basename -- "$(readlink -f -- "$CURRENT_LINK")")"
    last_verified_revision() { cat "$VERIFIED_RELEASE"; }
  fi
  git() {
    case "$*" in
      *"ls-remote --exit-code origin refs/heads/main") printf '%s\trefs/heads/main\n' "$CANDIDATE_SHA" ;;
      *"merge-base --is-ancestor "*) return 0 ;;
      *) return 1 ;;
    esac
  }
fi
