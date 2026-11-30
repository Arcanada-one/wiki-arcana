#!/usr/bin/env bash
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd)"
# shellcheck source=/dev/null
source "$root/deploy/broker/wiki-arcana-deploy"

# The activation-only fixture stubs fetch and build. The separate offline
# rollback fixture exercises the ancestry boundary using real Git objects.
if [[ -n "${WIKI_ARCANA_BROKER_TEST_ROOT:-}" ]]; then
  mkdir -p -- "${CHECKOUT%/*}"
  git() { [[ "$*" == *"merge-base --is-ancestor "* ]]; }
fi
