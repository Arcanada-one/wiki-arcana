import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const action = resolve(root, '.github/actions/deploy-credential/run.cjs');
const workflow = readFileSync(resolve(root, '.github/workflows/deploy.yml'), 'utf8');

describe('deploy credential action', () => {
  it('uses action inputs without exporting secrets in workflow env expressions', () => {
    expect(workflow.match(/^ {8}uses: \.\/\.github\/actions\/deploy-credential$/gm)).toHaveLength(3);
    expect(workflow.match(/^ {10}credential: \$\{\{ (github\.token|secrets\.OPSBOT_API_KEY) \}\}$/gm)).toHaveLength(3);
    const stepEnv = [...workflow.matchAll(/^ {8}env:\n((?: {10}[^\n]+\n)+)/gm)];
    expect(stepEnv.length).toBeGreaterThan(0);
    for (const [, variables] of stepEnv) {
      expect(variables).not.toMatch(/github\.token|secrets\.|GH_TOKEN|OPSBOT_API_KEY/);
    }
    expect(workflow).not.toContain('GITHUB_ENV');
  });

  it.each([
    ['readiness', 'fixture-credential', 'wiki-release-readiness.sh'],
    ['activation', 'fixture-credential', 'wiki-release-activation.sh'],
    ['notify', 'fixture-credential', 'wiki-deploy-notify.sh'],
    ['notify', '', 'wiki-deploy-notify.sh'],
  ])('passes %s credential on stdin and omits inherited secrets', (operation, credential, script) => {
    const directory = mkdtempSync(join(tmpdir(), 'wiki-action-boundary-'));
    try {
      writeFileSync(join(directory, 'bash'), `#!/usr/bin/env node
const fs = require('node:fs');
console.log(JSON.stringify({ args: process.argv.slice(2), env: process.env, input: fs.readFileSync(0, 'utf8') }));
process.exitCode = 17;
`, { mode: 0o700 });
      const result = spawnSync(process.execPath, [action], {
        encoding: 'utf8',
        env: {
          PATH: directory + ':' + process.env.PATH,
          INPUT_OPERATION: operation,
          INPUT_CREDENTIAL: credential,
          GITHUB_TOKEN: 'fixture-inherited',
          ACTIONS_RUNTIME_TOKEN: 'fixture-inherited',
          GH_TOKEN: 'fixture-inherited',
          OPSBOT_API_KEY_FALLBACK: 'fixture-inherited',
          github_token: 'fixture-inherited',
          fallback: 'fixture-inherited',
          key: 'fixture-inherited',
          GITHUB_OUTPUT: '/fixture/output',
          VAULT_ADDR: 'https://vault.fixture.invalid',
          RUN_URL: 'https://run.fixture.invalid',
        },
      });
      expect(result.status, result.stderr).toBe(17);
      expect(JSON.parse(result.stdout)).toEqual({
        args: ['scripts/ci/' + script],
        input: credential + '\n',
        env: {
          PATH: directory + ':' + process.env.PATH,
          GITHUB_OUTPUT: '/fixture/output',
          VAULT_ADDR: 'https://vault.fixture.invalid',
          RUN_URL: 'https://run.fixture.invalid',
        },
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects credentials that cannot be represented as one stdin line', () => {
    const result = spawnSync(process.execPath, [action], {
      encoding: 'utf8',
      env: { INPUT_OPERATION: 'activation', INPUT_CREDENTIAL: 'fixture\ninvalid' },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Invalid Wiki deployment action inputs');
    expect(result.stderr).not.toContain('fixture');
  });
});
