import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const resolver = resolve(import.meta.dirname, '../../scripts/ci-resolve-ops-key.sh');

function resolveKey(mode: 'vault' | 'login-network' | 'read-network' | 'denied' | 'missing', fallback = 'fixture-fallback') {
  const directory = mkdtempSync(join(tmpdir(), 'wiki-ops-credentials-'));
  const envFile = join(directory, 'deploy.env');
  try {
    if (mode !== 'missing') {
      writeFileSync(envFile, [
        'VAULT_ADDR=https://vault.example.invalid',
        'export VAULT_ROLE_ID=fixture-role',
        'export VAULT_SECRET_ID=fixture-secret-id',
      ].join('\n') + '\n', { mode: 0o600 });
    }
    return spawnSync('bash', ['-c', `
      clean_boundary() {
        [[ ! -v OPSBOT_API_KEY_FALLBACK && ! -v VAULT_ROLE_ID && ! -v VAULT_SECRET_ID && ! -v VAULT_TOKEN &&
           "$*" != *fixture-role* && "$*" != *fixture-secret-id* && "$*" != *fixture-vault-session* &&
           "$*" != *fixture-fallback* && "$*" != *fixture-ops-key* ]] || return 1
        local name
        for name in fallback role secret vault_token login_payload login_response secret_response; do
          if printenv "$name" >/dev/null; then return 1; fi
        done
      }
      jq() {
        clean_boundary "$@" || return 88
        command jq "$@"
      }
      curl() {
        clean_boundary "$@" || return 89
        [[ "$*" == '--disable '* ]] || return 90
        local endpoint
        for endpoint; do :; done
        case "$endpoint" in
          https://vault.example.invalid/v1/auth/approle/login)
            [[ "$*" == *'--data-binary @-'* ]] || return 91
            command jq -e '.role_id == "fixture-role" and .secret_id == "fixture-secret-id"' >/dev/null || return 92
            case "$MODE" in
              login-network) return 7 ;;
              denied) return 22 ;;
            esac
            printf '%s' '{"auth":{"client_token":"fixture-vault-session"}}'
            ;;
          https://vault.example.invalid/v1/arcanada/data/prod/wiki-arcana/opsbot)
            [[ "$*" == *'--header @-'* && "$(cat)" == 'X-Vault-Token: fixture-vault-session' ]] || return 93
            [[ "$MODE" != read-network ]] || return 28
            printf '%s' '{"data":{"data":{"api_key":"fixture-ops-key"}}}'
            ;;
          *) return 94 ;;
        esac
      }
      export -f clean_boundary jq curl
      exec bash "$1"
    `, 'ops-key-fixture', resolver], {
      encoding: 'utf8',
      input: fallback + '\n',
      env: {
        PATH: process.env.PATH,
        WIKI_DEPLOY_ENV_FILE: envFile,
        MODE: mode,
        fallback: 'inherited-placeholder',
        role: 'inherited-placeholder',
        secret: 'inherited-placeholder',
        vault_token: 'inherited-placeholder',
        login_payload: 'inherited-placeholder',
        login_response: 'inherited-placeholder',
        secret_response: 'inherited-placeholder',
      },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('Ops Bot credential boundaries', () => {
  it('passes the AppRole body and Vault session on stdin with clean child argv and environment', () => {
    const result = resolveKey('vault');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('fixture-ops-key\n');
  });

  it.each(['login-network', 'read-network', 'missing'] as const)('preserves optional fallback on %s', (mode) => {
    const result = resolveKey(mode);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('fixture-fallback');
  });

  it('returns no key when the deploy environment and fallback are absent', () => {
    const result = resolveKey('missing', '');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('fails closed on a denied AppRole login even when a fallback exists', () => {
    const result = resolveKey('denied');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
  });
});
