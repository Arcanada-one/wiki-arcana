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

function checkRelease(run: typeof ciRun, jobs = passingJobs) {
  return spawnSync('bash', ['-c', `
    gh() {
      case "$*" in
        'api --method GET repos/example/wiki/actions/workflows/ci.yml/runs '*)
          [[ "$*" == *" -f branch=main -f event=push -f head_sha=$GITHUB_SHA "* ]] || return 90
          printf '%s\\n' "$RUN_RESPONSE"
          ;;
        'api repos/example/wiki/actions/runs/42/attempts/2/jobs')
          printf '%s\\n' "$JOB_RESPONSE"
          ;;
        *) return 91 ;;
      esac
    }
    sleep() { return 92; }
    export -f gh sleep
    exec bash "$1"
  `, 'release-readiness-test', script], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GITHUB_REPOSITORY: 'example/wiki',
      GITHUB_SHA: sha,
      RUN_RESPONSE: JSON.stringify({ workflow_runs: [run] }),
      JOB_RESPONSE: JSON.stringify({ jobs }),
    },
  });
}

describe('release readiness', () => {
  it('accepts an exact main push with both release jobs successful in its completed attempt', () => {
    const result = checkRelease(ciRun);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`run 42 attempt 2 for ${sha}`);
  });

  it.each([
    { head_sha: 'b'.repeat(40) },
    { head_branch: 'other' },
    { event: 'pull_request' },
    { status: 'in_progress' },
  ])('waits when the returned run does not prove readiness (%j)', (overrides) => {
    const result = checkRelease({ ...ciRun, ...overrides });
    expect(result.status).toBe(92);
    expect(result.stdout).toContain(`Waiting for main push CI for ${sha}`);
  });

  it('rejects a failed CI attempt', () => {
    const result = checkRelease({ ...ciRun, conclusion: 'failure' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Main push CI failed for ${sha}`);
  });

  it.each([
    ['missing', []],
    ['skipped signing', [{ ...passingJobs[0], conclusion: 'skipped' }, passingJobs[1]]],
    ['failed rehearsal', [passingJobs[0], { ...passingJobs[1], conclusion: 'failure' }]],
  ] as const)('rejects %s release evidence', (_scenario, jobs) => {
    const result = checkRelease(ciRun, [...jobs]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Signed release candidate and migration rehearsal must both pass');
  });
});
