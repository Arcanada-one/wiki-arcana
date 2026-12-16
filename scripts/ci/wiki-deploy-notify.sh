#!/usr/bin/env bash
set -euo pipefail
set +a
unset OPSBOT_API_KEY_FALLBACK OPSBOT_API_KEY OPSBOT_KEY
export -n fallback key

IFS= read -r fallback
key="$(printf '%s\n' "$fallback" | bash scripts/ci-resolve-ops-key.sh)"
unset fallback
if [[ -z "$key" ]]; then exit 0; fi
[[ "$key" != *$'\n'* && "$key" != *$'\r'* ]]
payload="$(jq -cn --arg run "$RUN_URL" '{category:"fatal",agent:"wiki-arcana",title:"Wiki Arcana deploy failed",body:("Run: " + $run),dedup_key:"wiki-arcana-deploy-failed"}')"
printf 'Authorization: Bearer %s\n' "$key" |
  curl --disable -fsS --max-time 10 -X POST https://ops.arcanada.ai/events \
    -H @- -H 'Content-Type: application/json' --data-binary @/dev/fd/3 \
    3< <(printf '%s' "$payload")
