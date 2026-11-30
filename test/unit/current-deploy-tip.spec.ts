import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('skips a delayed older push and refuses stale or unverified manual deploys', () => {
  const script = resolve(import.meta.dirname, '../../scripts/ci/current-deploy-tip.test.sh');
  const result = spawnSync('bash', [script], { encoding: 'utf8', timeout: 10_000 });
  expect(result.status, result.stderr || result.stdout).toBe(0);
  expect(result.stdout).toContain('deployment tip guard self-test: PASS');
});
