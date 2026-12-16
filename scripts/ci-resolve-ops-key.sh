#!/usr/bin/env bash
set -euo pipefail

env_file="${WIKI_DEPLOY_ENV_FILE:-/srv/apps/wiki-arcana/.env}"
set +a
unset OPSBOT_API_KEY_FALLBACK OPSBOT_API_KEY OPSBOT_KEY
export -n fallback
IFS= read -r fallback || fallback=''
# The deploy environment is provisioned out of band. Without it, the
# failure notifier can use its fallback or skip notification.
if [[ ! -r "$env_file" ]]; then
  printf '%s' "$fallback"
  exit 0
fi

unset VAULT_ROLE_ID VAULT_SECRET_ID VAULT_TOKEN
# shellcheck source=/dev/null
. "$env_file"
set +a
export -n fallback role secret login_payload login_response vault_token secret_response
: "${VAULT_ADDR:?VAULT_ADDR is required}"
role="${VAULT_ROLE_ID:?VAULT_ROLE_ID is required}"
secret="${VAULT_SECRET_ID:?VAULT_SECRET_ID is required}"
unset VAULT_ROLE_ID VAULT_SECRET_ID VAULT_TOKEN OPSBOT_API_KEY_FALLBACK OPSBOT_API_KEY OPSBOT_KEY

fallback_or_fail() {
  local result="$1" operation="$2"
  if [[ -n "$fallback" && ( "$result" -eq 6 || "$result" -eq 7 || "$result" -eq 28 || "$result" -eq 35 ) ]]; then
    printf '%s' "$fallback"
    exit 0
  fi
  echo "Vault $operation failed without an eligible fallback condition" >&2
  exit 1
}

login_payload="$(printf '%s\0%s' "$role" "$secret" |
  jq -Rsc 'split("\u0000") | {role_id:.[0],secret_id:.[1]}')"
unset role secret
login_response="$(printf '%s' "$login_payload" |
  curl --disable --silent --show-error --fail --max-time 5     --header 'Content-Type: application/json' --data-binary @- "$VAULT_ADDR/v1/auth/approle/login")" ||
  fallback_or_fail "$?" 'AppRole login'
unset login_payload
vault_token="$(jq -er '.auth.client_token | strings | select(length > 0 and (test("[\r\n]") | not))' <<<"$login_response")"
unset login_response

secret_response="$(printf 'X-Vault-Token: %s\n' "$vault_token" |
  curl --disable --silent --show-error --fail --max-time 5     --header @- "$VAULT_ADDR/v1/arcanada/data/prod/wiki-arcana/opsbot")" ||
  fallback_or_fail "$?" 'secret read'
unset vault_token
jq -er '.data.data.api_key | strings | select(test("[\r\n]") | not)' <<<"$secret_response"
