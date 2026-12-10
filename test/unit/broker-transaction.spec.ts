import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');

it.each(['controller-kill', 'launcher-kill', 'guardian-kill', 'separate-session', 'uncertain-cutover'])(
  'holds the deploy lock through cleanup after %s',
  (scenario) => {
    const result = spawnSync('python3', ['-B', 'test/unit/fixtures/wiki-broker-lock.py', scenario], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
      timeout: 25_000,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain(`${scenario}: no writer survived lock release; release state verified`);
  },
);

it('keeps recovery fenced while the service manager job is unresolved', () => {
  const result = spawnSync('python3', ['-B', 'test/unit/fixtures/wiki-broker-lock.py', 'manager-pending'], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
    timeout: 25_000,
  });
  expect(result.status, result.stderr || result.stdout).toBe(0);
  expect(result.stdout).toContain('manager-pending: fence retained through uncertain outcomes; terminal job and rollback verified');
});

it.each([
  'none',
  'replace',
  'build-root',
  'build-reset',
  'build-setup',
  'archive',
  'extract',
  'build',
  'stage-reset',
  'stage-setup',
  'copy',
  'ownership',
  'permissions',
  'build-cleanup',
  'current-resolution',
  'publish-replacement',
  'publish',
])('checks release preparation with fault %s before activation', (fault) => {
  const result = spawnSync('bash', ['test/unit/fixtures/wiki-broker-build-stage.sh', fault], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
    timeout: 15_000,
  });
  expect(result.status, result.stderr || result.stdout).toBe(0);
  expect(result.stdout).toContain(
    ['none', 'replace'].includes(fault)
      ? 'complete release reached activation'
      : `${fault} failed before stage publication or activation`,
  );
});

function exercise(scenario: string, fault?: string) {
  return spawnSync('bash', ['test/unit/fixtures/wiki-broker-transaction.sh', scenario, ...(fault ? [fault] : [])], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
    timeout: 15_000,
  });
}

it.each([
  ['advance-push', 76],
  ['advance-manual', 1],
  ['unavailable', 1],
  ['malformed', 1],
])('refuses the cutover when the post-build main read is %s', (scenario, status) => {
  const result = exercise(scenario);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(`${scenario} refused switch with status ${status}`);
});

it.each([
  ['deploy', 'allocate'],
  ['deploy', 'write'],
  ['deploy', 'replace'],
  ['rollback', 'allocate'],
  ['rollback', 'write'],
  ['rollback', 'replace'],
  ['rollback-unverified', 'replace'],
  ['first-deploy-unverified', 'allocate'],
])('recovers or fences state after a %s publication %s fault and permits retry', (scenario, fault) => {
  const result = exercise(scenario, fault);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(`${scenario} ${fault} fault kept the previous state`);
  expect(result.stdout).toContain(`${scenario} retry verified the selected release`);
});

it.each(['fetch', 'tip', 'tip-unrecorded', 'interrupted'])('bounds a %s remote wait and releases the rollback lock', (scenario) => {
  const result = spawnSync('bash', ['test/unit/fixtures/wiki-broker-remote-deadline.sh', scenario], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
    timeout: 25_000,
  });
  expect(result.status, result.stderr || result.stdout).toBe(0);
  expect(result.stdout).toContain(`${scenario} left link, ledger, restart count and fence unchanged and reaped both processes`);
  expect(result.stdout).toContain('offline rollback succeeded while the remote fixture remained unavailable');
});
