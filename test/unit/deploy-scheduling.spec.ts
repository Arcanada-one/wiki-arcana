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
  expect(deploy).not.toContain('queue:');
  expect(deploy).toContain('    concurrency:\n      group: deploy-wiki-arcana\n      cancel-in-progress: false');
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
