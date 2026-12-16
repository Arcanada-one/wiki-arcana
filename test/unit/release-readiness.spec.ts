import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = resolve(import.meta.dirname, '../../scripts/wait-for-release-ci.sh');
const sha = 'a'.repeat(40);
const ciRun = {
  id: 42,
  run_attempt: 2,
  head_sha: sha,
  head_branch: 'main',
  event: 'push',
  status: 'completed',
  conclusion: 'success',
};
const passingJobs = ['signed-release-candidate', 'production-storage-image-migration-rehearsal'].map((name) => ({
  name,
  status: 'completed',
  conclusion: 'success',
}));

function checkRelease(runs: Array<typeof ciRun | null>, jobs = passingJobs, apiExit = 0, httpStatus = 200,
  totalJobs = jobs.length) {
  return spawnSync('bash', ['-c', `
    curl() {
      local header
      [[ "$*" == *' -H @- '* && "$*" != *fixture-gh-secret* && ! -v GH_TOKEN ]] &&
        ! printenv github_token >/dev/null || return 89
      IFS= read -r header
      [[ "$header" == 'Authorization: Bearer fixture-gh-secret' ]] || return 90
      case "$*" in
        *'/git/ref/heads/main')
          printf '{"ref":"refs/heads/main","object":{"type":"commit","sha":"%s"}}\\n200' "$GITHUB_SHA"
          return 0
          ;;
        *"--get https://api.example.invalid/repos/example/wiki/actions/workflows/ci.yml/runs --data-urlencode branch=main --data-urlencode event=push --data-urlencode head_sha=$GITHUB_SHA --data-urlencode per_page=1")
          if [[ "$API_EXIT" != 0 ]]; then
            return "$API_EXIT"
          fi
          if [[ -n "$AFTER_SLEEP" ]]; then
            printf '%s\\n' "$NEXT_RESPONSE"
          else
            printf '%s\\n' "$RUN_RESPONSE"
          fi
          ;;
        *'https://api.example.invalid/repos/example/wiki/actions/runs/42/attempts/2/jobs?per_page=100')
          printf 'jobs queried\\n' >&2
          printf '%s\\n' "$JOB_RESPONSE"
          ;;
        *) return 91 ;;
      esac
      printf '\\n%s' "$HTTP_STATUS"
    }
    sleep() {
      [[ "$1" == 120 ]] || return 92
      export AFTER_SLEEP=1
    }
    jq() {
      [[ ! -v GH_TOKEN && "$*" != *fixture-gh-secret* ]] || return 93
      command jq "$@"
    }
    export -f curl sleep jq
    exec bash "$1"
  `, 'release-readiness-test', script], {
    encoding: 'utf8',
    input: 'fixture-gh-secret\n',
    timeout: 30_000,
    env: {
      PATH: process.env.PATH,
      GITHUB_REPOSITORY: 'example/wiki',
      GITHUB_API_URL: 'https://api.example.invalid',
      GH_TOKEN: 'fixture-gh-secret',
      github_token: 'inherited-placeholder',
      GITHUB_SHA: sha,
      GITHUB_REF: 'refs/heads/main',
      GITHUB_EVENT_NAME: 'push',
      API_EXIT: String(apiExit),
      HTTP_STATUS: String(httpStatus),
      AFTER_SLEEP: '',
      RUN_RESPONSE: JSON.stringify({ workflow_runs: runs[0] ? [runs[0]] : [] }),
      NEXT_RESPONSE: JSON.stringify({ workflow_runs: runs[1] ? [runs[1]] : [] }),
      JOB_RESPONSE: JSON.stringify({ total_count: totalJobs, jobs }),
    },
  });
}

describe('release readiness', () => {
  it('accepts the exact successful main push and its two successful jobs on the selected attempt', () => {
    const result = checkRelease([ciRun]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`run 42 attempt 2 for ${sha}`);
  });

  it('allows CI to appear after an initial empty response', () => {
    const result = checkRelease([null, ciRun]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`run 42 attempt 2 for ${sha}`);
    expect(result.stdout.match(/Waiting for main push CI/g)).toHaveLength(1);
  });

  it.each([
    ['missing', null],
    ['still running', { ...ciRun, status: 'in_progress' }],
  ] as const)('times out when exact CI is %s', (_scenario, run) => {
    const result = checkRelease([run, run]);
    expect(result.status).toBe(1);
    expect(result.stdout.match(/Waiting for main push CI/g)).toHaveLength(26);
    expect(result.stderr).toContain(`Timed out waiting for successful main push CI for ${sha}`);
    expect(result.stderr).not.toContain('jobs queried');
  });

  it.each([
    { head_sha: 'b'.repeat(40) },
    { head_branch: 'other' },
    { event: 'pull_request' },
  ])('rejects a mismatched successful run (%j)', (overrides) => {
    const result = checkRelease([{ ...ciRun, ...overrides }]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`CI response did not identify a main push for ${sha}`);
    expect(result.stderr).not.toContain('jobs queried');
  });

  it.each(['failure', 'cancelled'])('rejects CI with conclusion %s', (conclusion) => {
    const result = checkRelease([{ ...ciRun, conclusion }]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Main push CI did not succeed for ${sha}`);
    expect(result.stderr).not.toContain('jobs queried');
  });

  it('fails closed when the run query hits its request timeout', () => {
    const result = checkRelease([ciRun], passingJobs, 28);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain('jobs queried');
  });

  it('refuses a redirect even when its body describes a successful run', () => {
    const result = checkRelease([ciRun], passingJobs, 0, 302);
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain('jobs queried');
  });

  it('refuses a partial jobs inventory even when the required jobs are on the first page', () => {
    const result = checkRelease([ciRun], passingJobs, 0, 200, passingJobs.length + 1);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Signed release candidate and migration rehearsal must both pass');
  });

  it.each([
    ['missing jobs', []],
    ['duplicate signing jobs', [...passingJobs, passingJobs[0]]],
    ['skipped signing', [{ ...passingJobs[0], conclusion: 'skipped' }, passingJobs[1]]],
    ['failed rehearsal', [passingJobs[0], { ...passingJobs[1], conclusion: 'failure' }]],
  ] as const)('rejects %s in an otherwise successful CI run', (_scenario, jobs) => {
    const result = checkRelease([ciRun], [...jobs]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Signed release candidate and migration rehearsal must both pass');
  });
});
