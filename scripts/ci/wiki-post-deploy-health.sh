#!/usr/bin/env bash
set -euo pipefail

decoder="${BASH_SOURCE[0]%/*}/../../deploy/broker/decode-http-json.py"
read_local_json() {
  curl --disable --noproxy '*' -fsS --max-time 5 --write-out '\n%{http_code}' \
    "http://127.0.0.1:4110/$1" | python3 -IBS "$decoder"
}

[[ "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ ]]
# systemctl restart can return before the service starts listening.
for attempt in {1..10}; do
  if read_local_json health | jq -e '.status == "ok"' >/dev/null; then
    break
  fi
  if [[ "$attempt" == 10 ]]; then
    echo '::error::wiki-arcana did not become healthy on :4110' >&2
    exit 1
  fi
  sleep 2
done

if ! read_local_json version |
  jq -e --arg revision "$GITHUB_SHA" '.service == "wiki-arcana" and .revision == $revision' >/dev/null; then
  echo "::error::wiki-arcana /version did not report deployed revision $GITHUB_SHA" >&2
  exit 1
fi
echo "wiki-arcana running revision: $GITHUB_SHA"
