import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(resolve(import.meta.dirname, '../../.github/workflows/deploy.yml'), 'utf8');
const readyStep = workflow.match(/^ {8}id: ready\n[\s\S]*?^ {8}run: \|\n((?: {10}[^\n]*\n)+)/m)?.[1] ?? '';
const run = readyStep.replace(/^ {10}/gm, '');
const eventSha = 'a'.repeat(40);

function checkOptIn(value?: string, ciExit = 0, mainSha = eventSha, tipExit = 0, event = 'push') {
  const directory = mkdtempSync(join(tmpdir(), 'wiki-auto-opt-in-'));
  const output = join(directory, 'output');
  try {
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-c', `
      bash() {
        [[ "$*" == 'scripts/wait-for-release-ci.sh' && ! -v GH_TOKEN ]] &&
          ! printenv github_token >/dev/null || return 90
        [[ "$(cat)" == 'fixture-api-credential' ]] || return 93
        echo 'exact CI queried'
        return "$CI_EXIT"
      }
      curl() {
        [[ "$*" == *" $GITHUB_API_URL/repos/$GITHUB_REPOSITORY/git/ref/heads/main" ]] || return 91
        [[ ! -v GH_TOKEN && "$*" != *fixture-api-credential* ]] || return 94
        [[ "$(cat)" == 'Authorization: Bearer fixture-api-credential' ]] || return 95
        echo 'live main queried' >&2
        if [[ "$TIP_EXIT" != 0 ]]; then
          return "$TIP_EXIT"
        fi
        jq -cn --arg sha "$MAIN_SHA" '{ref:"refs/heads/main",object:{type:"commit",sha:$sha}}'
        printf '\\n200'
      }
      jq() {
        [[ ! -v GH_TOKEN && "$*" != *fixture-api-credential* ]] || return 96
        command jq "$@"
      }
      export -f curl jq
      ${run}
    `], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: output,
        CI_EXIT: String(ciExit),
        TIP_EXIT: String(tipExit),
        MAIN_SHA: mainSha,
        GITHUB_SHA: eventSha,
        GITHUB_EVENT_NAME: event,
        GITHUB_REF: 'refs/heads/main',
        GITHUB_API_URL: 'https://github-fixture.invalid',
        GITHUB_REPOSITORY: 'fixture/wiki',
        GH_TOKEN: 'fixture-api-credential',
        github_token: 'inherited-placeholder',
        ...(value === undefined ? {} : { WIKI_AUTO_DEPLOY_ENABLED: value }),
      },
    });
    return { result, authorization: readFileSync(output, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('automatic deployment opt-in', () => {
  it.each([undefined, '', 'false', 'TRUE'])('keeps automatic readiness closed for %j', (value) => {
    const { result, authorization } = checkOptIn(value);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Automatic Wiki deployment is disabled');
    expect(result.stdout).not.toContain('exact CI queried');
    expect(result.stderr).not.toContain('live main queried');
    expect(authorization).toBe('');
  });

  it('authorizes only after explicit opt-in and successful exact CI', () => {
    const { result, authorization } = checkOptIn('true');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('exact CI queried');
    expect(result.stderr).toContain('live main queried');
    expect(authorization).toBe('authorized=true\n');
  });

  it('does not authorize a failed exact CI lookup', () => {
    const { result, authorization } = checkOptIn('true', 1);
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain('live main queried');
    expect(authorization).toBe('');
  });

  it('does not authorize a superseded push even when its exact CI passed', () => {
    const { result, authorization } = checkOptIn('true', 0, 'b'.repeat(40));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('exact CI queried');
    expect(result.stdout).toContain('before authorization');
    expect(result.stderr).toContain('live main queried');
    expect(authorization).toBe('');
  });

  it('fails closed when the main tip cannot be read after successful exact CI', () => {
    const { result, authorization } = checkOptIn('true', 0, eventSha, 22);
    expect(result.status).toBeGreaterThan(0);
    expect(result.stdout).toContain('exact CI queried');
    expect(result.stderr).toContain('live main queried');
    expect(authorization).toBe('');
  });

  it('checks live main for manual deployment without waiting for automatic release CI', () => {
    const current = checkOptIn(undefined, 1, eventSha, 0, 'workflow_dispatch');
    expect(current.result.status).toBe(0);
    expect(current.result.stdout).not.toContain('exact CI queried');
    expect(current.authorization).toBe('authorized=true\n');

    const stale = checkOptIn(undefined, 1, 'b'.repeat(40), 0, 'workflow_dispatch');
    expect(stale.result.status).toBe(1);
    expect(stale.authorization).toBe('');
  });

  it('requires readiness authorization for automatic and manual deploys', () => {
    expect(workflow).toContain("github.event_name == 'workflow_dispatch' || (github.event_name == 'push' && vars.WIKI_AUTO_DEPLOY_ENABLED == 'true')");
    expect(workflow).toContain('authorized: ${{ steps.ready.outputs.authorized }}');
    expect(workflow).toMatch(
      /needs\.release-readiness\.result == 'success' &&\s+needs\.release-readiness\.outputs\.authorized == 'true'/,
    );
    expect(workflow).toContain('needs: [verify-release]');
  });
});

describe('activation broker identity', () => {
  it.each([
    { installed: 'older broker', checkout: 'reviewed broker', authorized: false },
    { installed: 'reviewed broker', checkout: 'older broker', authorized: false },
    { installed: 'reviewed broker', checkout: 'reviewed broker', authorized: true },
  ])('checks installed and checkout bytes before sudo: %j', ({ installed, checkout, authorized }) => {
    const activation = workflow.match(/^ {8}id: activation\n[\s\S]*?^ {8}run: \|\n((?: {10}[^\n]*\n)+)/m)?.[1] ?? '';
    const script = activation.replace(/^ {10}/gm, '');
    const directory = mkdtempSync(join(tmpdir(), 'wiki-activation-broker-'));
    try {
      mkdirSync(join(directory, 'scripts/ci'), { recursive: true });
      mkdirSync(join(directory, 'deploy/broker'), { recursive: true });
      writeFileSync(join(directory, 'scripts/ci/current-deploy-tip.sh'),
        '#!/bin/bash\n[[ ! -v GH_TOKEN && $# == 0 && "$(cat)" == fixture-api-credential ]] && ! printenv github_token >/dev/null || exit 97\nprintf "true\\n"\n',
        { mode: 0o700 });
      const digest = createHash('sha256').update('reviewed broker').digest('hex');
      writeFileSync(join(directory, 'deploy/broker/wiki-arcana-deploy'), checkout);
      writeFileSync(join(directory, 'installed-broker'), installed);
      writeFileSync(join(directory, 'deploy/broker/installed.sha256'),
        `${digest}  deploy/broker/wiki-arcana-deploy\n${digest}  installed-broker\n`);
      const result = spawnSync('bash', ['-c', `
        sha256sum() {
          [[ ! -v GH_TOKEN && "$*" != *fixture-api-credential* ]] || return 97
          command sha256sum "$@"
        }
        sudo() {
          [[ ! -v GH_TOKEN && "$*" != *fixture-api-credential* ]] || return 98
          printf 'broker called: %s\\n' "$*"
        }
        ${script}
      `], { cwd: directory, encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_SHA: eventSha, GH_TOKEN: 'fixture-api-credential', github_token: 'inherited-placeholder' } });
      if (authorized) {
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain(`broker called: -n /usr/local/sbin/wiki-arcana-deploy deploy ${eventSha}`);
      } else {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('Wiki deploy broker identity mismatch');
        expect(result.stdout).not.toContain('broker called');
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('fatal deploy evidence', () => {
  it('sends the Ops Bot header via stdin and preserves the JSON request body', () => {
    const step = workflow.match(/^ {6}- name: Emit deduplicated fatal evidence\n[\s\S]*?^ {8}run: \|\n((?: {10}[^\n]*\n)+)/m)?.[1] ?? '';
    const script = step.replace(/^ {10}/gm, '');
    const runUrl = 'https://github-fixture.invalid/fixture/wiki/actions/runs/123';
    const result = spawnSync('bash', ['-c', `
      clean_boundary() {
        [[ ! -v OPSBOT_API_KEY_FALLBACK && ! -v OPSBOT_KEY && "$*" != *fixture-ops-credential* ]] &&
          ! printenv fallback >/dev/null && ! printenv key >/dev/null
      }
      bash() {
        clean_boundary "$@" || return 89
        [[ "$*" == 'scripts/ci-resolve-ops-key.sh' && "$(cat)" == fixture-ops-credential ]] || return 90
        printf '%s' fixture-ops-credential
      }
      jq() {
        clean_boundary "$@" || return 90
        command jq "$@"
      }
      curl() {
        clean_boundary "$@" || return 90
        [[ " $* " == *' -H @- '* ]] || return 91
        [[ " $* " == *' -X POST https://ops.arcanada.ai/events '* ]] || return 92
        [[ " $* " == *' -H Content-Type: application/json '* ]] || return 93
        [[ " $* " == *' --data-binary @/dev/fd/3 '* ]] || return 94
        [[ "$(cat)" == 'Authorization: Bearer fixture-ops-credential' ]] || return 95
        cat /dev/fd/3
      }
      ${script}
    `], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, RUN_URL: runUrl, OPSBOT_API_KEY_FALLBACK: 'fixture-ops-credential',
        fallback: 'inherited-placeholder', key: 'inherited-placeholder',
      },
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      category: 'fatal',
      agent: 'wiki-arcana',
      title: 'Wiki Arcana deploy failed',
      body: `Run: ${runUrl}`,
      dedup_key: 'wiki-arcana-deploy-failed',
    });
  });
});
