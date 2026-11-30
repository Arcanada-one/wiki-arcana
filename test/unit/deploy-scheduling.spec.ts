import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');

it('acquires the non-cancelling shared queue only in the deploy job', () => {
  const workflow = readFileSync(resolve(root, '.github/workflows/deploy.yml'), 'utf8');
  expect(workflow.match(/^\s*concurrency:/gm)).toHaveLength(1);
  const deploy = workflow.slice(workflow.indexOf('\n  deploy:\n'));
  expect(deploy).toContain('    needs: [verify-release]');
  expect(deploy).toContain('    concurrency:\n      group: deploy-wiki-arcana\n      queue: max\n      cancel-in-progress: false');
});

it('lets ready push B and current manual C proceed while pending push A becomes stale', () => {
  const result = spawnSync('bash', ['scripts/ci/wiki-release-scheduling.test.sh'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15_000,
  });
  expect(result.status, result.stderr || result.stdout).toBe(0);
  expect(result.stdout).toContain('Pending A skipped, ready B and current manual C activated while A waited');
});

it.each(['', 'health', 'version'])('verifies loopback JSON with malformed response at %s', (probe) => {
  const revision = 'a'.repeat(40);
  const result = spawnSync('bash', ['-c', `
    curl() {
      local endpoint="\${!#}"
      [[ "$endpoint" == http://127.0.0.1:4110/* ]] || return 1
      if [[ "$INVALID_PROBE" == "\${endpoint##*/}" ]]; then printf '\\000'; fi
      case "$endpoint" in
        */health) printf '{"status":"ok"}' ;;
        */version) printf '{"service":"wiki-arcana","revision":"%s"}' "$GITHUB_SHA" ;;
        *) return 1 ;;
      esac
      printf '\\n200'
    }
    sleep() { :; }
    export -f curl sleep
    exec bash scripts/ci/wiki-post-deploy-health.sh
  `], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    env: { PATH: process.env.PATH, GITHUB_SHA: revision, INVALID_PROBE: probe },
  });
  expect(result.status, result.stderr).toBe(probe ? 1 : 0);
  if (probe) {
    expect(result.stderr).toContain('Invalid HTTP JSON response');
    expect(result.stdout).not.toContain('running revision');
  } else {
    expect(result.stdout).toContain(`wiki-arcana running revision: ${revision}`);
  }
});
